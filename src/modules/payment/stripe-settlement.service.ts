import mongoose from "mongoose";
import type Stripe from "stripe";

import { Batch } from "../batch/batch.model.js";
import { Order } from "../order/order.model.js";
import {
  CheckoutAttempt,
  type ICheckoutAttempt,
  type SettlementReason,
} from "./checkout-attempt.model.js";
import { Payment } from "./payment.model.js";

type Session = mongoose.mongo.ClientSession;
type Outcome = "settled" | "refund_pending" | "manual_review";
const terminal = new Set(["settled", "refund_pending", "manual_review"]);
const supported = new Set([
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "checkout.session.expired",
]);

function intentId(checkout: Stripe.Checkout.Session): string | undefined {
  const value = checkout.payment_intent;
  return typeof value === "string" ? value : value?.id;
}

function mismatch(
  attempt: ICheckoutAttempt,
  checkout: Stripe.Checkout.Session,
  paid: boolean,
): SettlementReason | undefined {
  if (attempt.provider !== "stripe") return "provider_conflict";
  if (
    attempt.sessionId !== checkout.id ||
    checkout.mode !== "payment" ||
    checkout.metadata?.orderId !== String(attempt._id) ||
    !attempt.attemptId ||
    checkout.metadata?.attemptId !== attempt.attemptId
  )
    return "transaction_mismatch";
  const intent = intentId(checkout);
  if (
    (paid && (!intent || !/^pi_[a-zA-Z0-9]+$/.test(intent))) ||
    (attempt.paymentIntentId && attempt.paymentIntentId !== intent)
  )
    return "transaction_mismatch";
  if (checkout.currency !== "bdt" || attempt.currency !== "BDT")
    return "currency_mismatch";
  const minor = Math.round(attempt.amount * 100);
  if (
    !Number.isFinite(attempt.amount) ||
    attempt.amount <= 0 ||
    !Number.isSafeInteger(minor) ||
    Math.abs(attempt.amount * 100 - minor) > 1e-7 ||
    !Number.isSafeInteger(checkout.amount_total) ||
    checkout.amount_total !== minor
  )
    return "amount_mismatch";
}

async function finish(
  attempt: ICheckoutAttempt,
  outcome: Outcome,
  reason: SettlementReason,
  session: Session,
) {
  const saved = await CheckoutAttempt.updateOne(
    { _id: attempt._id, tranId: attempt.tranId, sessionId: attempt.sessionId },
    {
      $set: {
        state: outcome === "manual_review" ? "review" : outcome,
        settlementOutcome: outcome,
        settlementReason: reason,
        settlementAt: new Date(),
        updatedAt: new Date(),
      },
      $unset: { reusableUntil: 1 },
    },
    { session, runValidators: true },
  );
  if (saved.matchedCount !== 1) throw new Error("Settlement claim changed");
  return { outcome };
}

/** Only signed webhook objects enter this service. No provider requests in transactions. */
export async function processStripeEvent(event: Stripe.Event) {
  if (event.livemode)
    throw Object.assign(new Error("Live Stripe events are rejected"), {
      status: 400,
    });
  if (!supported.has(event.type)) return { outcome: "ignored" };
  const checkout = event.data.object as Stripe.Checkout.Session;
  if (
    checkout.object !== "checkout.session" ||
    typeof checkout.id !== "string" ||
    !/^cs_[a-zA-Z0-9_]+$/.test(checkout.id)
  )
    throw Object.assign(new Error("Invalid Stripe session"), { status: 400 });
  if (checkout.livemode)
    throw Object.assign(new Error("Live Stripe events are rejected"), {
      status: 400,
    });
  const success =
    event.type === "checkout.session.completed" ||
    event.type === "checkout.session.async_payment_succeeded";
  // A completed session can still be waiting for an asynchronous payment.
  if (success && checkout.payment_status !== "paid")
    return { outcome: "ignored" };

  let session: Session | undefined;
  try {
    session = await mongoose.startSession();
    const activeSession = session;
    const result = await session.withTransaction(
      async () => {
        // Metadata is corroborating evidence, never the lookup key.
        const attempt = await CheckoutAttempt.findOne({
          sessionId: checkout.id,
        })
          .session(activeSession)
          .lean();
        // Also covers delivery before checkout session persistence commits.
        if (!attempt) throw new Error("Checkout session is not stored");
        const issue = mismatch(attempt, checkout, success);
        if (terminal.has(attempt.settlementOutcome ?? "")) {
          // A late negative or contradictory event cannot downgrade committed money.
          return { outcome: attempt.settlementOutcome };
        }
        // Serialize all event types for this order; driver retries write conflicts.
        const lock = await CheckoutAttempt.updateOne(
          { _id: attempt._id, tranId: attempt.tranId, sessionId: checkout.id },
          { $inc: { settlementVersion: 1 }, $set: { updatedAt: new Date() } },
          { session: activeSession },
        );
        if (lock.matchedCount !== 1)
          throw new Error("Settlement claim changed");
        if (issue)
          return finish(attempt, "manual_review", issue, activeSession);

        const intent = intentId(checkout);
        const evidence = await CheckoutAttempt.updateOne(
          { _id: attempt._id, tranId: attempt.tranId, sessionId: checkout.id },
          {
            $set: {
              stripeEventId: event.id,
              ...(intent ? { paymentIntentId: intent } : {}),
            },
          },
          { session: activeSession, runValidators: true },
        );
        if (evidence.matchedCount !== 1)
          throw new Error("Settlement claim changed");
        if (!success) {
          // Do not change the order or create a terminal receipt that could block
          // a genuine paid event delivered later. The order claim stays closed.
          const saved = await CheckoutAttempt.updateOne(
            {
              _id: attempt._id,
              tranId: attempt.tranId,
              sessionId: checkout.id,
            },
            {
              $set: {
                state:
                  event.type === "checkout.session.expired"
                    ? "cancelled"
                    : "failed",
                updatedAt: new Date(),
              },
              $unset: { reusableUntil: 1 },
            },
            { session: activeSession, runValidators: true },
          );
          if (saved.matchedCount !== 1)
            throw new Error("Settlement claim changed");
          return {
            outcome:
              event.type === "checkout.session.expired"
                ? "cancelled"
                : "failed",
          };
        }

        const tranId = intent!;
        const existing = await Payment.findOne({ tranId })
          .session(activeSession)
          .lean();
        if (existing) {
          if (
            existing.provider === "stripe" &&
            existing.status === "VALID" &&
            String(existing.orderId) === String(attempt._id) &&
            existing.buyerEmail === attempt.buyerEmail &&
            existing.amount === attempt.amount &&
            existing.currency === "BDT" &&
            (existing.settlementOutcome === "settled" ||
              existing.settlementOutcome === "refund_pending")
          )
            return finish(
              attempt,
              existing.settlementOutcome,
              existing.settlementReason ?? "existing_payment",
              activeSession,
            );
          return finish(
            attempt,
            "manual_review",
            "provider_conflict",
            activeSession,
          );
        }

        const order = await Order.findById(attempt._id)
          .session(activeSession)
          .lean();
        const metadata = attempt.orderSnapshot ?? order;
        if (!metadata)
          return finish(
            attempt,
            "manual_review",
            "order_missing",
            activeSession,
          );
        if (order && order.buyerEmail !== attempt.buyerEmail)
          return finish(
            attempt,
            "manual_review",
            "order_changed",
            activeSession,
          );
        // Another provider's paid receipt for this order requires explicit review.
        const otherPayment = await Payment.findOne({
          orderId: attempt._id,
          status: "VALID",
        })
          .session(activeSession)
          .lean();
        if (otherPayment && otherPayment.provider !== "stripe")
          return finish(
            attempt,
            "manual_review",
            "provider_conflict",
            activeSession,
          );

        const changed =
          order &&
          (order.totalAmount !== attempt.amount ||
            (attempt.orderSnapshot &&
              String(order.batchId) !== String(attempt.orderSnapshot.batchId)));
        await Payment.create(
          [
            {
              orderId: attempt._id,
              batchId: metadata.batchId,
              provider: "stripe",
              tranId,
              amount: attempt.amount,
              currency: "BDT",
              status: "VALID",
              buyerEmail: attempt.buyerEmail,
              operatorEmail: metadata.operatorEmail,
              cropName: metadata.cropName,
              createdAt: new Date(),
            },
          ],
          { session: activeSession },
        );

        let outcome: "settled" | "refund_pending" = "refund_pending";
        let reason: SettlementReason = !order
          ? "order_missing"
          : order.paymentStatus === "paid"
            ? "order_already_paid"
            : changed
              ? "order_changed"
              : "order_ineligible";
        if (
          order &&
          order.status === "pending" &&
          order.paymentStatus === "unpaid" &&
          !changed &&
          Number.isSafeInteger(order.quantityKg) &&
          order.quantityKg > 0
        ) {
          const updated = await Order.updateOne(
            {
              _id: order._id,
              status: "pending",
              paymentStatus: "unpaid",
              buyerEmail: attempt.buyerEmail,
              totalAmount: attempt.amount,
            },
            { $set: { status: "confirmed", paymentStatus: "paid" } },
            { session: activeSession, runValidators: true },
          );
          if (updated.matchedCount !== 1) throw new Error("Order changed");
          const stock = await Batch.updateOne(
            {
              _id: order.batchId,
              status: "open",
              harvestDate: { $gt: new Date() },
              availableKg: { $gte: order.quantityKg },
            },
            { $inc: { availableKg: -order.quantityKg } },
            { session: activeSession },
          );
          if (stock.matchedCount === 1) {
            outcome = "settled";
            reason = "fulfilled";
          } else {
            const restored = await Order.updateOne(
              { _id: order._id, paymentStatus: "paid" },
              {
                $set: { status: order.status, paymentStatus: "refund_pending" },
              },
              { session: activeSession, runValidators: true },
            );
            if (restored.matchedCount !== 1) throw new Error("Order changed");
            reason = "batch_unavailable";
          }
        } else if (order && order.paymentStatus === "unpaid") {
          const flagged = await Order.updateOne(
            { _id: order._id, paymentStatus: "unpaid", status: order.status },
            { $set: { paymentStatus: "refund_pending" } },
            { session: activeSession, runValidators: true },
          );
          if (flagged.matchedCount !== 1) throw new Error("Order changed");
        }
        const receipt = await Payment.updateOne(
          { tranId, provider: "stripe", status: "VALID" },
          { $set: { settlementOutcome: outcome, settlementReason: reason } },
          { session: activeSession, runValidators: true },
        );
        if (receipt.matchedCount !== 1) throw new Error("Receipt changed");
        return finish(attempt, outcome, reason, activeSession);
      },
      { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } },
    );
    if (!result) throw new Error("Settlement did not commit");
    return result;
  } catch {
    throw Object.assign(
      new Error("Stripe settlement could not be committed; retry or reconcile"),
      { status: 503 },
    );
  } finally {
    await session?.endSession();
  }
}
