import { randomBytes } from "node:crypto";
import mongoose from "mongoose";

import { env } from "../../config/env.js";

import { Batch } from "../batch/batch.model.js";
import { Order } from "../order/order.model.js";
import { deliveryPostcodeSchema } from "../order/order.validation.js";
import { CheckoutAttempt } from "./checkout-attempt.model.js";
import type { ICheckoutAttempt } from "./checkout-attempt.model.js";
import {
  assertPaymentGatewayConfigured,
  initiatePayment,
  initiatePaymentPayloadSchema,
  isTrustedGatewayUrl,
  PaymentGatewayError,
} from "./payment.gateway.js";
import { sslCommerzConfigSchema } from "./payment.config.js";

function httpError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}

function reusable(attempt: ICheckoutAttempt, email: string, amount: number) {
  return (
    attempt.provider !== "stripe" &&
    attempt.state === "ready" &&
    attempt.buyerEmail === email &&
    attempt.amount === amount &&
    attempt.currency === "BDT" &&
    Boolean(attempt.sessionKey) &&
    Boolean(attempt.gatewayUrl) &&
    isTrustedGatewayUrl(attempt.gatewayUrl ?? "") &&
    attempt.reusableUntil instanceof Date &&
    attempt.reusableUntil.getTime() > Date.now()
  );
}

export interface PaymentInitResult {
  orderId: string;
  tranId: string;
  gatewayUrl: string;
}

export async function initOrderPayment(
  buyerEmail: string,
  orderId: string,
): Promise<PaymentInitResult> {
  if (!/^[0-9a-f]{24}$/i.test(orderId))
    throw httpError(400, "Invalid order id");
  if (!buyerEmail) throw httpError(401, "Authentication required");
  const config = sslCommerzConfigSchema.safeParse(env);
  if (!config.success || config.data.SSLCOMMERZ_CHECKOUT_ENABLED !== true) {
    throw httpError(503, "Sandbox checkout is disabled or not configured");
  }
  assertPaymentGatewayConfigured();

  const order = await Order.findOne({ _id: orderId, buyerEmail }).lean();
  // Same response for absent and another buyer's orders.
  if (!order) throw httpError(404, "Order not found");
  if (order.status !== "pending" || order.paymentStatus !== "unpaid") {
    throw httpError(409, "Order must be pending and unpaid");
  }
  const amount = initiatePaymentPayloadSchema.shape.amount.safeParse(
    order.totalAmount,
  );
  if (!amount.success)
    throw httpError(
      400,
      "Order total must be BDT 10–500000 with at most two decimal places",
    );

  const batch = await Batch.findById(order.batchId).lean();
  if (!batch || batch.status !== "open")
    throw httpError(409, "Batch is not open");
  if (
    !(batch.harvestDate instanceof Date) ||
    !Number.isFinite(batch.harvestDate.getTime()) ||
    batch.harvestDate.getTime() <= Date.now()
  ) {
    throw httpError(409, "Batch harvest must be in the future");
  }
  if (
    !Number.isSafeInteger(order.quantityKg) ||
    order.quantityKg <= 0 ||
    !Number.isFinite(batch.availableKg) ||
    batch.availableKg < order.quantityKg
  ) {
    throw httpError(409, "Insufficient available stock");
  }

  // These values are stored order snapshots, never client payment input.
  // Legacy orders without a postcode cannot be sent to the gateway.
  const postcode = deliveryPostcodeSchema.safeParse(order.deliveryPostcode);
  if (!postcode.success) {
    throw httpError(
      400,
      "A stored delivery postcode containing exactly 4 digits is required for checkout",
    );
  }
  const customer = initiatePaymentPayloadSchema.shape.customer.safeParse({
    name: order.buyerName,
    email: order.buyerEmail,
    phone: order.buyerPhone,
    address: order.deliveryAddress,
    city: order.deliveryDistrict,
    postcode: postcode.data,
  });
  if (!customer.success)
    throw httpError(400, "Required customer information is missing or invalid");
  const payload = initiatePaymentPayloadSchema.safeParse({
    tranId: randomBytes(14).toString("hex"),
    amount: amount.data,
    productName: order.batchTitle,
    itemCount: 1,
    customer: customer.data,
  });
  if (!payload.success)
    throw httpError(400, "Invalid stored order payment information");

  const now = new Date();
  const attempt: ICheckoutAttempt = {
    _id: new mongoose.Types.ObjectId(orderId),
    buyerEmail,
    provider: "sslcommerz",
    tranId: payload.data.tranId,
    amount: amount.data,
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
          attemptId: 1,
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
      const existing = await CheckoutAttempt.findById(attempt._id)
        .select("+sessionKey")
        .lean();
      if (existing && reusable(existing, buyerEmail, amount.data)) {
        return {
          orderId,
          tranId: existing.tranId,
          gatewayUrl: existing.gatewayUrl!,
        };
      }
      throw httpError(
        409,
        "Checkout already active or requires reconciliation",
      );
    }
  }

  let session;
  try {
    session = await initiatePayment(payload.data);
  } catch (error) {
    const definitive =
      error instanceof PaymentGatewayError &&
      ["NOT_CONFIGURED", "INVALID_INPUT", "PROVIDER_REJECTED"].includes(
        error.code,
      );
    try {
      await CheckoutAttempt.updateOne(
        { _id: attempt._id, tranId: attempt.tranId, state: "initiating" },
        {
          $set: {
            state: definitive ? "rejected" : "uncertain",
            updatedAt: new Date(),
          },
        },
      );
    } catch {
      // The initiating lock remains closed if recording failure also fails.
      throw httpError(503, "Checkout requires reconciliation");
    }
    if (error instanceof PaymentGatewayError) throw error;
    throw httpError(502, "Payment gateway request failed");
  }

  try {
    const result = await CheckoutAttempt.updateOne(
      { _id: attempt._id, tranId: attempt.tranId, state: "initiating" },
      {
        $set: {
          state: "ready",
          sessionKey: session.sessionKey,
          gatewayUrl: session.gatewayUrl,
          // Local reuse window, not proof of provider expiry. After this window
          // reconciliation is required; it never triggers a new gateway request.
          reusableUntil: new Date(Date.now() + 10 * 60_000),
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
  return { orderId, tranId: attempt.tranId, gatewayUrl: session.gatewayUrl };
}
