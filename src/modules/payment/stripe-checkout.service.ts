import { randomUUID } from "node:crypto";
import mongoose from "mongoose";

import { env } from "../../config/env.js";
import { Batch } from "../batch/batch.model.js";
import { Order } from "../order/order.model.js";
import {
  CheckoutAttempt,
  type ICheckoutAttempt,
} from "./checkout-attempt.model.js";
import { getStripeClient } from "./stripe.config.js";

function httpError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}

export function isTrustedStripeCheckoutUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.hostname === "checkout.stripe.com" &&
      !url.username &&
      !url.password &&
      !url.port &&
      url.pathname.startsWith("/c/pay/")
    );
  } catch {
    return false;
  }
}

function reusable(attempt: ICheckoutAttempt, email: string, amount: number) {
  return (
    attempt.provider === "stripe" &&
    attempt.state === "ready" &&
    attempt.buyerEmail === email &&
    attempt.amount === amount &&
    attempt.currency === "BDT" &&
    Boolean(attempt.sessionId) &&
    isTrustedStripeCheckoutUrl(attempt.gatewayUrl ?? "") &&
    attempt.reusableUntil instanceof Date &&
    attempt.reusableUntil.getTime() > Date.now()
  );
}

export async function initStripeCheckout(buyerEmail: string, orderId: string) {
  if (!/^[0-9a-f]{24}$/i.test(orderId))
    throw httpError(400, "Invalid order id");
  if (!buyerEmail) throw httpError(401, "Authentication required");
  if (env.STRIPE_CHECKOUT_ENABLED !== true)
    throw httpError(503, "Stripe checkout is disabled");
  let stripe;
  try {
    stripe = getStripeClient();
  } catch {
    throw httpError(503, "Stripe checkout is not configured");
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
  // Only a definitive rejection permits a new attempt. Never steal stale
  // initiating/uncertain locks: the provider may already have a live session.
  const { _id, ...attemptFields } = attempt;
  let claimed;
  try {
    claimed = await CheckoutAttempt.findOneAndUpdate(
      { _id, state: "rejected", buyerEmail },
      {
        $set: attemptFields,
        $unset: {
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
        },
      },
      { new: true, runValidators: true },
    );
  } catch {
    throw httpError(503, "Unable to claim checkout attempt");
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
        throw httpError(503, "Unable to claim checkout attempt");
      }
      const existing = await CheckoutAttempt.findById(attempt._id).lean();
      if (existing && reusable(existing, buyerEmail, amount)) {
        return {
          orderId,
          sessionId: existing.sessionId!,
          checkoutUrl: existing.gatewayUrl!,
        };
      }
      throw httpError(
        409,
        "Checkout already active or requires reconciliation",
      );
    }
  }

  const claimFilter: mongoose.QueryFilter<ICheckoutAttempt> = {
    _id: attempt._id,
    tranId: attemptId,
    provider: "stripe",
    state: "initiating",
  };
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
      { idempotencyKey: `stripe-checkout:${orderId}:${attemptId}` },
    );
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
    )
      throw new Error("Invalid Stripe session");
  } catch {
    try {
      await CheckoutAttempt.updateOne(claimFilter, {
        $set: { state: "uncertain", updatedAt: new Date() },
      });
    } catch {
      throw httpError(503, "Checkout requires reconciliation");
    }
    throw httpError(502, "Stripe checkout request failed");
  }
  try {
    const result = await CheckoutAttempt.updateOne(
      claimFilter,
      {
        $set: {
          state: "ready",
          sessionId: session.id,
          ...(session.payment_intent
            ? {
                paymentIntentId:
                  typeof session.payment_intent === "string"
                    ? session.payment_intent
                    : session.payment_intent.id,
              }
            : {}),
          gatewayUrl: session.url,
          reusableUntil: new Date(session.expires_at * 1000),
          updatedAt: new Date(),
        },
      },
      { runValidators: true },
    );
    if (result.matchedCount !== 1) throw new Error("Lost checkout claim");
  } catch {
    throw httpError(
      503,
      "Unable to persist checkout session; reconciliation required",
    );
  }
  return { orderId, sessionId: session.id, checkoutUrl: session.url };
}
