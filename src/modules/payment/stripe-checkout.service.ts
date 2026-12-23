import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import pino from "pino";
import type Stripe from "stripe";

import { env } from "../../config/env.js";
import { Batch } from "../batch/batch.model.js";
import { Order } from "../order/order.model.js";
import {
  CheckoutAttempt,
  type ICheckoutAttempt,
  type SettlementReason,
} from "./checkout-attempt.model.js";
import { getStripeClient } from "./stripe.config.js";
import { processStripeEvent } from "./stripe-settlement.service.js";

// Checkout failures are logged with a stable, secret-free `code` so operators
// can tell a missing env var from a Stripe API rejection in production. The
// central error handler masks 5xx messages, so this log line is the only place
// the reason survives for support.
const logger = pino({ name: "stripe-checkout" });

function httpError(status: number, message: string, code?: string): Error {
  const error = Object.assign(new Error(message), { status });
  if (code) Object.assign(error, { code });
  return error;
}

/** 503: checkout cannot start locally — env, claim or persistence. */
function checkoutUnavailable(
  code: string,
  message: string,
  detail: Record<string, unknown> = {},
): Error {
  logger.warn({ status: 503, code, ...detail }, message);
  return httpError(503, message, code);
}

/** 502: Stripe rejected the request or answered with an unusable session. */
function gatewayFailure(
  code: string,
  message: string,
  detail: Record<string, unknown> = {},
): Error {
  logger.error({ status: 502, code, ...detail }, message);
  return httpError(502, message, code);
}

/** 409: a live checkout claim owns this order, or the order turned ineligible. */
function checkoutConflict(
  code: string,
  message: string,
  detail: Record<string, unknown> = {},
): Error {
  logger.warn({ status: 409, code, ...detail }, message);
  return httpError(409, message, code);
}

// Key-shaped tokens never reach a log line: only Stripe's own classification
// survives, with credentials redacted from the provider message.
const SECRET_TOKEN_PATTERN =
  /\b(?:sk|pk|rk)_(?:test|live)_[A-Za-z0-9]+|\bwhsec_[A-Za-z0-9]+/g;

function stripeRejection(reason: unknown): Record<string, unknown> {
  if (!(reason instanceof Error)) return { message: "unknown failure" };
  const stripe = reason as Error & {
    type?: unknown;
    code?: unknown;
    statusCode?: unknown;
  };
  return {
    type: typeof stripe.type === "string" ? stripe.type : undefined,
    stripeCode: typeof stripe.code === "string" ? stripe.code : undefined,
    statusCode:
      typeof stripe.statusCode === "number" ? stripe.statusCode : undefined,
    message: stripe.message.replace(SECRET_TOKEN_PATTERN, "[redacted]"),
  };
}

// Hostnames Stripe uses for hosted Checkout payment links. The session id
// always follows the prefix, so a bare prefix without one never matches.
const TRUSTED_CHECKOUT_PATHS = ["/c/pay/", "/g/pay/"];

export function isTrustedStripeCheckoutUrl(value: string): boolean {
  try {
    // The original string is never rewritten: callers keep the URL exactly as
    // the provider sent it, query and fragment included.
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.hostname !== "checkout.stripe.com" ||
      url.username ||
      url.password ||
      url.port
    ) {
      return false;
    }
    return TRUSTED_CHECKOUT_PATHS.some(
      (prefix) =>
        url.pathname.startsWith(prefix) && url.pathname.length > prefix.length,
    );
  } catch {
    return false;
  }
}

// How long an `initiating`/`uncertain` claim is honoured before it counts as
// abandoned. A Stripe session request completes in seconds, so anything older
// can no longer be waited on and must not strand a pending, unpaid order.
export const CHECKOUT_LOCK_GRACE_MS = 60_000;

/**
 * The claim is only live while it can still hand the buyer a working,
 * non-expired gateway URL. `reusableUntil` mirrors Stripe's own `expires_at`,
 * and a URL is persisted only after it passed validation, so a missing or
 * untrusted URL means no buyer ever received a payable link.
 */
function hasLiveCheckoutUrl(attempt: ICheckoutAttempt): boolean {
  return (
    isTrustedStripeCheckoutUrl(attempt.gatewayUrl ?? "") &&
    attempt.reusableUntil instanceof Date &&
    attempt.reusableUntil.getTime() > Date.now()
  );
}

function reusable(attempt: ICheckoutAttempt, email: string, amount: number) {
  return (
    attempt.provider === "stripe" &&
    attempt.state === "ready" &&
    attempt.buyerEmail === email &&
    attempt.amount === amount &&
    attempt.currency === "BDT" &&
    Boolean(attempt.sessionId) &&
    hasLiveCheckoutUrl(attempt)
  );
}

/**
 * Whether an existing claim may be replaced by a fresh attempt. The caller
 * has already verified the order is still `pending` + `unpaid`, so a terminal
 * non-payment cannot hide captured money: money is only possible while a
 * settlement outcome exists or the attempt sits in manual review, and those
 * claims are never stolen. Everything else blocks only while it could still
 * produce a payable checkout URL.
 */
function lockIsStale(attempt: ICheckoutAttempt): boolean {
  if (attempt.settlementOutcome) return false;
  switch (attempt.state) {
    case "ready":
      // Expired, abandoned or URL-less sessions can never be paid again.
      return !hasLiveCheckoutUrl(attempt);
    case "initiating":
    case "uncertain": {
      // The provider request may still be running, or its session may not
      // have been handed out yet: only age proves the attempt was abandoned.
      const age =
        attempt.updatedAt instanceof Date
          ? Date.now() - attempt.updatedAt.getTime()
          : Number.POSITIVE_INFINITY;
      return age >= CHECKOUT_LOCK_GRACE_MS;
    }
    // Verified failure, cancellation and a Stripe `checkout.session.expired`
    // webhook all end here without capturing money for this order.
    case "failed":
    case "cancelled":
      return true;
    default:
      // `review`, `settled` and `refund_pending` keep their lock.
      return false;
  }
}

// Session identity and settlement evidence never survive into a replacement
// attempt: a late webhook for the replaced session must find no claim instead
// of a claim that now belongs to a different attempt.
const CLEAR_CHECKOUT_EVIDENCE = {
  sessionId: 1,
  paymentIntentId: 1,
  stripeEventId: 1,
  sessionKey: 1,
  gatewayUrl: 1,
  reusableUntil: 1,
  settlementOutcome: 1,
  settlementReason: 1,
  settlementAt: 1,
  verifiedPayment: 1,
} as const;

export async function initStripeCheckout(buyerEmail: string, orderId: string) {
  if (!/^[0-9a-f]{24}$/i.test(orderId))
    throw httpError(400, "Invalid order id");
  if (!buyerEmail) throw httpError(401, "Authentication required");
  if (env.STRIPE_CHECKOUT_ENABLED !== true)
    throw checkoutUnavailable(
      "STRIPE_CHECKOUT_DISABLED",
      "Stripe checkout is disabled",
      { orderId },
    );
  let stripe;
  try {
    stripe = getStripeClient();
  } catch {
    // Variable names only: which credential is absent is the diagnosis, the
    // credential itself must never be logged or returned.
    const missing = [
      ...(env.STRIPE_SECRET_KEY ? [] : ["STRIPE_SECRET_KEY"]),
      ...(env.STRIPE_WEBHOOK_SECRET ? [] : ["STRIPE_WEBHOOK_SECRET"]),
    ];
    throw checkoutUnavailable(
      "STRIPE_CHECKOUT_NOT_CONFIGURED",
      "Stripe checkout is not configured",
      missing.length
        ? { orderId, missing }
        : { orderId, reason: "stripe_client_init_failed" },
    );
  }

  const order = await Order.findOne({ _id: orderId, buyerEmail }).lean();
  if (!order) throw httpError(404, "Order not found");
  if (order.status !== "pending" || order.paymentStatus !== "unpaid")
    throw httpError(409, "Order must be pending and unpaid");
  const amount = order.totalAmount;
  const minorAmount = Math.round(amount * 100);
  if (
    !Number.isFinite(amount) ||
    amount < 10 ||
    amount > 500_000 ||
    !Number.isSafeInteger(minorAmount) ||
    Math.abs(amount * 100 - minorAmount) > 1e-7
  )
    throw httpError(400, "Invalid stored order amount");

  const batch = await Batch.findById(order.batchId).lean();
  if (!batch || batch.status !== "open")
    throw httpError(409, "Batch is not open");
  if (
    !(batch.harvestDate instanceof Date) ||
    !Number.isFinite(batch.harvestDate.getTime()) ||
    batch.harvestDate.getTime() <= Date.now()
  )
    throw httpError(409, "Batch harvest must be in the future");
  if (
    !Number.isFinite(batch.minOrderKg) ||
    order.quantityKg < batch.minOrderKg
  )
    throw httpError(409, "Quantity is below the minimum order kg");
  if (
    !Number.isSafeInteger(order.quantityKg) ||
    order.quantityKg <= 0 ||
    !Number.isFinite(batch.availableKg) ||
    batch.availableKg < order.quantityKg
  )
    throw httpError(409, "Insufficient available stock");

  const successUrl = new URL("/payment/success", env.CLIENT_URL);
  const cancelUrl = new URL("/payment/cancel", env.CLIENT_URL);
  successUrl.searchParams.set("orderId", orderId);
  cancelUrl.searchParams.set("orderId", orderId);
  const attemptId = randomUUID();
  const now = new Date();
  const attempt: ICheckoutAttempt = {
    _id: new mongoose.Types.ObjectId(orderId),
    buyerEmail,
    provider: "stripe",
    attemptId,
    tranId: attemptId,
    amount,
    currency: "BDT",
    state: "initiating",
    createdAt: now,
    updatedAt: now,
    orderSnapshot: {
      batchId: order.batchId,
      operatorEmail: order.operatorEmail,
      cropName: order.cropName,
    },
  };
  // A new attempt takes over a claim only when it can no longer produce a
  // payable checkout URL; a live session always wins so one order can never
  // hold two buyable sessions at once.
  const { _id, ...attemptFields } = attempt;
  let claimed;
  try {
    claimed = await CheckoutAttempt.findOneAndUpdate(
      { _id, state: "rejected", buyerEmail },
      { $set: attemptFields, $unset: CLEAR_CHECKOUT_EVIDENCE },
      { new: true, runValidators: true },
    );
  } catch {
    throw checkoutUnavailable("CHECKOUT_CLAIM_UNAVAILABLE", "Unable to claim checkout attempt", { orderId });
  }
  if (!claimed) {
    try {
      await CheckoutAttempt.create(attempt);
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !("code" in error) ||
        error.code !== 11000
      ) {
        throw checkoutUnavailable("CHECKOUT_CLAIM_UNAVAILABLE", "Unable to claim checkout attempt", { orderId });
      }
      const existing = await CheckoutAttempt.findById(attempt._id).lean();
      if (existing && reusable(existing, buyerEmail, amount)) {
        return {
          orderId,
          sessionId: existing.sessionId!,
          checkoutUrl: existing.gatewayUrl!,
        };
      }
      // An expired, abandoned or URL-less session used to lock the order
      // forever; replace it instead so a pending, unpaid order stays payable.
      if (!existing || !lockIsStale(existing)) {
        throw checkoutConflict(
          "CHECKOUT_LOCKED",
          "Checkout already active or requires reconciliation",
          { orderId },
        );
      }
      // Conditional on the stale claim itself: only one concurrent retry can
      // take it over, and the loser sees whatever replaced it.
      let reclaimed;
      try {
        reclaimed = await CheckoutAttempt.findOneAndUpdate(
          {
            _id: attempt._id,
            tranId: existing.tranId,
            state: existing.state,
            buyerEmail,
          },
          { $set: attemptFields, $unset: CLEAR_CHECKOUT_EVIDENCE },
          { new: true, runValidators: true },
        );
      } catch {
        throw checkoutUnavailable("CHECKOUT_CLAIM_UNAVAILABLE", "Unable to claim checkout attempt", { orderId });
      }
      if (!reclaimed) {
        const current = await CheckoutAttempt.findById(attempt._id).lean();
        if (current && reusable(current, buyerEmail, amount)) {
          return {
            orderId,
            sessionId: current.sessionId!,
            checkoutUrl: current.gatewayUrl!,
          };
        }
        throw checkoutConflict(
          "CHECKOUT_LOCKED",
          "Checkout already active or requires reconciliation",
          { orderId },
        );
      }
    }
  }

  const claimFilter: mongoose.QueryFilter<ICheckoutAttempt> = {
    _id: attempt._id,
    tranId: attemptId,
    provider: "stripe",
    state: "initiating",
  };
  // Best effort: an uncertain attempt is visible to recovery and is never
  // claimed again blindly before the grace period, so a failed mark must not
  // mask the original error.
  async function markUncertain(): Promise<void> {
    try {
      await CheckoutAttempt.updateOne(claimFilter, {
        $set: { state: "uncertain", updatedAt: new Date() },
      });
    } catch {
      // Reconciliation reports the stuck attempt instead.
    }
  }
  let session;
  try {
    session = await stripe.checkout.sessions.create(
      {
        mode: "payment",
        allowed_payment_method_types: ["card"],
        adaptive_pricing: { enabled: false },
        line_items: [
          {
            price_data: {
              currency: "bdt",
              unit_amount: minorAmount,
              product_data: { name: order.batchTitle },
            },
            quantity: 1,
          },
        ],
        metadata: { orderId, attemptId },
        payment_intent_data: { metadata: { orderId, attemptId } },
        success_url: successUrl.toString(),
        cancel_url: cancelUrl.toString(),
      },
      // Scoped to this attempt: a replaced claim carries a fresh id, so a
      // retry never replays an earlier attempt's key, while SDK-level retries
      // of this very request stay deduplicated at Stripe.
      { idempotencyKey: `stripe-checkout:${orderId}:${attemptId}` },
    );
  } catch (reason) {
    await markUncertain();
    throw gatewayFailure(
      "STRIPE_SESSION_CREATE_REJECTED",
      "Stripe checkout request failed",
      { orderId, stripe: stripeRejection(reason) },
    );
  }

  // The session now exists at Stripe. Record its identity before validating
  // anything else, so the webhook and recovery can always find this attempt
  // even when the returned URL or metadata is rejected below.
  try {
    const persisted = await CheckoutAttempt.updateOne(
      claimFilter,
      {
        $set: {
          sessionId: session.id,
          ...(session.payment_intent
            ? {
                paymentIntentId:
                  typeof session.payment_intent === "string"
                    ? session.payment_intent
                    : session.payment_intent.id,
              }
            : {}),
          updatedAt: new Date(),
        },
      },
      { runValidators: true },
    );
    if (persisted.matchedCount !== 1) throw new Error("Lost checkout claim");
  } catch {
    await markUncertain();
    throw checkoutUnavailable(
      "CHECKOUT_SESSION_PERSIST_FAILED",
      "Unable to persist checkout session; reconciliation required",
      { orderId, stage: "session_identity" },
    );
  }

  if (
    !session.id ||
    session.status !== "open" ||
    session.livemode ||
    session.currency !== "bdt" ||
    session.amount_total !== minorAmount ||
    !session.url ||
    !isTrustedStripeCheckoutUrl(session.url) ||
    !Number.isFinite(session.expires_at) ||
    session.expires_at * 1000 <= Date.now()
  ) {
    await markUncertain();
    throw gatewayFailure(
      "STRIPE_SESSION_INVALID",
      "Stripe checkout request failed",
      { orderId, stage: "session_validation" },
    );
  }
  try {
    const result = await CheckoutAttempt.updateOne(
      { ...claimFilter, sessionId: session.id },
      {
        $set: {
          state: "ready",
          gatewayUrl: session.url,
          reusableUntil: new Date(session.expires_at * 1000),
          updatedAt: new Date(),
        },
      },
      { runValidators: true },
    );
    if (result.matchedCount !== 1) throw new Error("Lost checkout claim");
  } catch {
    throw checkoutUnavailable(
      "CHECKOUT_SESSION_READY_PERSIST_FAILED",
      "Unable to persist checkout session; reconciliation required",
      { orderId, stage: "session_ready" },
    );
  }
  return { orderId, sessionId: session.id, checkoutUrl: session.url };
}

export type StripeRecoveryAction =
  | "restore_checkout"
  | "settle_payment"
  | "release_claim"
  | "manual_review"
  | "no_change";

export interface StripeRecoveryInput {
  orderId: string;
  sessionId: string;
  apply: boolean;
}

export interface StripeRecoveryResult {
  orderId: string;
  sessionId: string | null;
  action: StripeRecoveryAction;
  applied: boolean;
  reason: string;
  attemptState: string;
}

const ORDER_ID_PATTERN = /^[0-9a-f]{24}$/i;
const STRIPE_SESSION_PATTERN = /^cs_[a-zA-Z0-9_]+$/;

/**
 * Corroborates a retrieved Stripe session against the stored attempt. Any
 * difference is a reason to keep the attempt in manual review: money is never
 * moved on a session that does not belong to this attempt, at this amount.
 */
function recoveryMismatchReason(
  attempt: ICheckoutAttempt,
  session: Stripe.Checkout.Session,
  sessionId: string,
): SettlementReason | undefined {
  if (session.livemode) return "validation_mismatch";
  if (
    session.object !== "checkout.session" ||
    session.id !== sessionId ||
    session.mode !== "payment"
  )
    return "transaction_mismatch";
  if (attempt.provider !== "stripe") return "provider_conflict";
  if (session.metadata?.orderId !== String(attempt._id))
    return "transaction_mismatch";
  if (
    attempt.attemptId &&
    session.metadata?.attemptId !== attempt.attemptId
  )
    return "transaction_mismatch";
  if (attempt.sessionId && attempt.sessionId !== session.id)
    return "transaction_mismatch";
  if (session.currency !== "bdt" || attempt.currency !== "BDT")
    return "currency_mismatch";
  const minor = Math.round(attempt.amount * 100);
  if (!Number.isSafeInteger(minor) || session.amount_total !== minor)
    return "amount_mismatch";
  return undefined;
}

/** Conditional on still being the same uncertain claim; never overwrites. */
async function flagRecoveryReview(
  attempt: ICheckoutAttempt,
  reason: SettlementReason,
): Promise<boolean> {
  const result = await CheckoutAttempt.updateOne(
    { _id: attempt._id, tranId: attempt.tranId, state: "uncertain" },
    {
      $set: {
        state: "review",
        settlementOutcome: "manual_review",
        settlementReason: reason,
        settlementAt: new Date(),
        updatedAt: new Date(),
      },
      $unset: { reusableUntil: 1 },
    },
    { runValidators: true },
  );
  return result.matchedCount === 1;
}

function recoverySessionIdFilter(
  attempt: ICheckoutAttempt,
  sessionId: string,
) {
  return {
    _id: attempt._id,
    tranId: attempt.tranId,
    provider: "stripe",
    state: "uncertain",
    // Accept a missing sessionId or the one this run already verified.
    $or: [{ sessionId: null }, { sessionId }],
  } as mongoose.QueryFilter<ICheckoutAttempt>;
}

/**
 * Recovers a checkout attempt whose Stripe session was created but never
 * recorded (for example after a gateway URL validation failure). Dry-run by
 * default: only `apply: true` writes, and every write is a conditional atomic
 * update that a concurrent webhook or operator can only win once.
 */
export async function recoverStripeCheckoutAttempt(
  input: StripeRecoveryInput,
): Promise<StripeRecoveryResult> {
  const orderId = (input.orderId ?? "").trim();
  const sessionId = (input.sessionId ?? "").trim();
  if (!ORDER_ID_PATTERN.test(orderId))
    throw httpError(400, "Invalid order id");
  if (!STRIPE_SESSION_PATTERN.test(sessionId))
    throw httpError(400, "Invalid Stripe session id");

  const attempt = await CheckoutAttempt.findOne({ _id: orderId }).lean();
  if (!attempt) throw httpError(404, "Checkout attempt not found");

  const base = {
    orderId,
    sessionId: attempt.sessionId ?? sessionId,
    attemptState: attempt.state,
  };

  // Anything but an uncertain claim is ambiguous or terminal: preserve it.
  if (attempt.state !== "uncertain") {
    return {
      ...base,
      action: "no_change",
      applied: false,
      reason: `attempt_state_${attempt.state}`,
    };
  }

  let stripe;
  try {
    stripe = getStripeClient();
  } catch {
    // Which state blocked the client is the diagnosis; values stay out of logs.
    const disabled = env.STRIPE_CHECKOUT_ENABLED !== true;
    throw checkoutUnavailable(
      disabled ? "STRIPE_CHECKOUT_DISABLED" : "STRIPE_CHECKOUT_NOT_CONFIGURED",
      disabled ? "Stripe checkout is disabled" : "Stripe checkout is not configured",
      { orderId, sessionId },
    );
  }
  let session: Stripe.Checkout.Session;
  try {
    session = await stripe.checkout.sessions.retrieve(sessionId);
  } catch (reason) {
    throw gatewayFailure(
      "STRIPE_SESSION_RETRIEVE_FAILED",
      "Stripe session could not be retrieved",
      { orderId, sessionId, stripe: stripeRejection(reason) },
    );
  }

  const mismatch = recoveryMismatchReason(attempt, session, sessionId);
  if (mismatch) {
    const applied = input.apply
      ? await flagRecoveryReview(attempt, mismatch)
      : false;
    return {
      ...base,
      sessionId,
      action: "manual_review",
      applied,
      reason: mismatch,
    };
  }

  const expiresAt = Number.isFinite(session.expires_at)
    ? new Date(session.expires_at * 1000)
    : undefined;

  if (session.payment_status === "paid") {
    if (!input.apply)
      return {
        ...base,
        sessionId,
        action: "settle_payment",
        applied: false,
        reason: "session_paid",
      };
    // Record the verified session id first: settlement looks attempts up by it.
    const saved = await CheckoutAttempt.updateOne(
      recoverySessionIdFilter(attempt, session.id),
      {
        $set: {
          sessionId: session.id,
          ...(session.payment_intent
            ? {
                paymentIntentId:
                  typeof session.payment_intent === "string"
                    ? session.payment_intent
                    : session.payment_intent.id,
              }
            : {}),
          updatedAt: new Date(),
        },
      },
      { runValidators: true },
    );
    if (saved.matchedCount !== 1)
      return {
        ...base,
        action: "no_change",
        applied: false,
        reason: "attempt_changed",
      };
    // Reuse the verified atomic settlement; it re-checks identity, order and
    // stock under the same conditional claims as a live webhook.
    const outcome = await processStripeEvent({
      id: `evt_recovery_${session.id}`,
      object: "event",
      livemode: false,
      type: "checkout.session.completed",
      created: Math.floor(Date.now() / 1000),
      data: { object: session },
    } as unknown as Stripe.Event);
    return {
      ...base,
      sessionId,
      action: "settle_payment",
      applied: true,
      reason: `settlement_${outcome.outcome}`,
    };
  }

  if (session.status === "expired") {
    if (!input.apply)
      return {
        ...base,
        sessionId,
        action: "release_claim",
        applied: false,
        reason: "session_expired",
      };
    const released = await CheckoutAttempt.updateOne(
      recoverySessionIdFilter(attempt, session.id),
      {
        $set: {
          state: "rejected",
          sessionId: session.id,
          updatedAt: new Date(),
        },
        $unset: { gatewayUrl: 1, reusableUntil: 1, sessionKey: 1 },
      },
      { runValidators: true },
    );
    return {
      ...base,
      sessionId,
      action: released.matchedCount === 1 ? "release_claim" : "no_change",
      applied: released.matchedCount === 1,
      reason: released.matchedCount === 1 ? "session_expired" : "attempt_changed",
    };
  }

  if (
    session.status === "open" &&
    session.url &&
    isTrustedStripeCheckoutUrl(session.url) &&
    expiresAt &&
    expiresAt.getTime() > Date.now()
  ) {
    if (!input.apply)
      return {
        ...base,
        sessionId,
        action: "restore_checkout",
        applied: false,
        reason: "session_open",
      };
    const restored = await CheckoutAttempt.updateOne(
      recoverySessionIdFilter(attempt, session.id),
      {
        $set: {
          state: "ready",
          sessionId: session.id,
          gatewayUrl: session.url,
          reusableUntil: expiresAt,
          updatedAt: new Date(),
        },
      },
      { runValidators: true },
    );
    if (restored.matchedCount !== 1)
      return {
        ...base,
        action: "no_change",
        applied: false,
        reason: "attempt_changed",
      };
    return {
      ...base,
      sessionId,
      action: "restore_checkout",
      applied: true,
      reason: "session_open",
    };
  }

  // Open session with an unusable URL, or an asynchronous/unknown state:
  // ambiguous, so preserve it for manual review instead of guessing.
  const reason: SettlementReason =
    session.status === "open" ? "validation_mismatch" : "risk_review";
  const applied = input.apply
    ? await flagRecoveryReview(attempt, reason)
    : false;
  return {
    ...base,
    sessionId,
    action: "manual_review",
    applied,
    reason,
  };
}
