import mongoose from "mongoose";

import { Order } from "../order/order.model.js";
import { Payment } from "./payment.model.js";
import { CheckoutAttempt } from "./checkout-attempt.model.js";
import type { ICheckoutAttempt } from "./checkout-attempt.model.js";
import { queryTransaction } from "./payment.gateway.js";
import { settlePayment } from "./payment-settlement.service.js";
import type { PaymentCallbackBody } from "./payment-callback.validation.js";

export type CallbackKind = "success" | "fail" | "cancel" | "ipn";
export interface CallbackResult {
  orderId: string;
  outcome: "settled" | "failed" | "cancelled" | "pending";
  retryable: boolean;
  rejected?: boolean;
}

function result(
  attempt: ICheckoutAttempt,
  outcome: CallbackResult["outcome"],
  retryable = false,
): CallbackResult {
  return { orderId: String(attempt._id), outcome, retryable };
}

function completed(attempt: ICheckoutAttempt): CallbackResult | undefined {
  if (attempt.settlementOutcome === "settled")
    return result(attempt, "settled");
  if (
    attempt.settlementOutcome === "refund_pending" ||
    attempt.settlementOutcome === "manual_review"
  )
    return result(attempt, "pending");
}

async function pending(
  attempt: ICheckoutAttempt,
  reason: ICheckoutAttempt["callbackReason"],
  retryable: boolean,
  rejected = false,
) {
  await CheckoutAttempt.updateOne(
    {
      _id: attempt._id,
      tranId: attempt.tranId,
      settlementOutcome: {
        $nin: ["settled", "refund_pending", "manual_review"],
      },
      callbackOutcome: { $nin: ["failed", "cancelled"] },
    },
    {
      $set: {
        state: "review",
        callbackOutcome: "pending",
        callbackReason: reason,
        callbackAt: new Date(),
        updatedAt: new Date(),
      },
    },
    { runValidators: true },
  );
  return { ...result(attempt, "pending", retryable), rejected };
}

async function settle(
  attempt: ICheckoutAttempt,
  valId: string,
): Promise<CallbackResult> {
  const settled = await settlePayment(attempt.tranId, valId);
  if (
    settled.orderId !== String(attempt._id) ||
    settled.tranId !== attempt.tranId
  ) {
    return pending(attempt, "identity_mismatch", false, true);
  }
  if (settled.outcome === "settled") return result(attempt, "settled");
  if (settled.outcome === "verification_failed") {
    return {
      ...result(
        attempt,
        "pending",
        settled.reason === "verification_unavailable",
      ),
      rejected: settled.reason !== "verification_unavailable",
    };
  }
  if (settled.outcome === "verification_mismatch")
    return { ...result(attempt, "pending"), rejected: true };
  return result(attempt, "pending");
}

async function recordTerminal(
  attempt: ICheckoutAttempt,
  status: "FAILED" | "CANCELLED",
): Promise<CallbackResult> {
  const session = await mongoose.startSession();
  try {
    const saved = await session.withTransaction(
      async () => {
        const current = await CheckoutAttempt.findOne({
          _id: attempt._id,
          tranId: attempt.tranId,
        })
          .session(session)
          .lean();
        if (
          !current ||
          current.amount !== attempt.amount ||
          current.buyerEmail !== attempt.buyerEmail ||
          current.currency !== "BDT"
        ) {
          throw new Error("Checkout identity changed");
        }
        const final = completed(current);
        if (final) return final;
        const lock = await CheckoutAttempt.updateOne(
          { _id: current._id, tranId: current.tranId },
          {
            $inc: { settlementVersion: 1 },
          },
          { session },
        );
        if (lock.matchedCount !== 1) throw new Error("Checkout claim changed");
        const outcome = status === "FAILED" ? "failed" : "cancelled";
        const existing = await Payment.findOne({ tranId: current.tranId })
          .session(session)
          .lean();
        if (
          existing &&
          (existing.status !== status ||
            String(existing.orderId) !== String(current._id) ||
            existing.buyerEmail !== current.buyerEmail ||
            existing.amount !== current.amount ||
            existing.currency !== "BDT")
        ) {
          await CheckoutAttempt.updateOne(
            { _id: current._id, tranId: current.tranId },
            {
              $set: {
                state: "review",
                callbackOutcome: "pending",
                callbackReason: "payment_conflict",
                callbackAt: new Date(),
                updatedAt: new Date(),
              },
            },
            { session, runValidators: true },
          );
          return result(current, "pending");
        }
        if (!existing) {
          const order = await Order.findById(current._id)
            .session(session)
            .lean();
          const metadata = current.orderSnapshot ?? order;
          if (!metadata || (order && order.buyerEmail !== current.buyerEmail)) {
            await CheckoutAttempt.updateOne(
              { _id: current._id, tranId: current.tranId },
              {
                $set: {
                  state: "review",
                  callbackOutcome: "pending",
                  callbackReason: "order_missing",
                  callbackAt: new Date(),
                  updatedAt: new Date(),
                },
              },
              { session, runValidators: true },
            );
            return result(current, "pending");
          }
          await Payment.create(
            [
              {
                orderId: current._id,
                batchId: metadata.batchId,
                tranId: current.tranId,
                valId: "",
                amount: current.amount,
                currency: "BDT",
                status,
                buyerEmail: current.buyerEmail,
                operatorEmail: metadata.operatorEmail,
                cropName: metadata.cropName,
                createdAt: new Date(),
              },
            ],
            { session },
          );
        }
        // Only a pending, unpaid order may transition to failed. Existing paid,
        // refund-pending and terminal orders retain their states.
        await Order.updateOne(
          {
            _id: current._id,
            buyerEmail: current.buyerEmail,
            status: "pending",
            paymentStatus: "unpaid",
          },
          {
            $set: { status: "failed" },
          },
          { session, runValidators: true },
        );
        const updated = await CheckoutAttempt.updateOne(
          { _id: current._id, tranId: current.tranId },
          {
            $set: {
              state: outcome,
              callbackOutcome: outcome,
              callbackReason:
                status === "FAILED" ? "verified_failed" : "verified_cancelled",
              callbackAt: new Date(),
              updatedAt: new Date(),
            },
            $unset: { reusableUntil: 1 },
          },
          { session, runValidators: true },
        );
        if (updated.matchedCount !== 1)
          throw new Error("Checkout claim changed");
        return result(current, outcome);
      },
      { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } },
    );
    if (!saved) throw new Error("Callback did not commit");
    return saved;
  } finally {
    await session.endSession();
  }
}

export async function processPaymentCallback(
  kind: CallbackKind,
  body: PaymentCallbackBody,
): Promise<CallbackResult> {
  const attempt = await CheckoutAttempt.findOne({
    tranId: body.tran_id,
  }).lean();
  if (!attempt)
    throw Object.assign(new Error("Checkout attempt not found"), {
      status: 404,
    });
  if (attempt.provider === "stripe")
    throw Object.assign(new Error("Checkout provider conflict"), {
      status: 409,
    });
  const final = completed(attempt);
  if (final) return final;
  if (
    kind === "success" ||
    (kind === "ipn" &&
      body.val_id &&
      !["FAILED", "CANCELLED", "PENDING"].includes(body.status ?? ""))
  ) {
    if (!body.val_id) return { ...result(attempt, "pending"), rejected: true };
    return settle(attempt, body.val_id);
  }
  let transactions;
  try {
    transactions = await queryTransaction(attempt.tranId);
  } catch {
    return pending(attempt, "query_unavailable", true);
  }
  if (
    transactions.some(
      (entry) =>
        entry.tranId !== attempt.tranId ||
        entry.amount !== attempt.amount ||
        entry.currency !== "BDT" ||
        attempt.currency !== "BDT",
    )
  ) {
    return pending(attempt, "identity_mismatch", false, true);
  }
  const successful = transactions.filter(
    (entry) => entry.status === "VALID" || entry.status === "VALIDATED",
  );
  if (successful.length) {
    const validationIds = new Set(successful.map((entry) => entry.valId));
    if (validationIds.size !== 1 || !successful[0].valId)
      return pending(attempt, "ambiguous_query", true);
    return settle(attempt, successful[0].valId);
  }
  if (
    !transactions.length ||
    transactions.some((entry) => entry.status === "PENDING")
  )
    return pending(attempt, "provider_pending", true);
  const statuses = new Set(transactions.map((entry) => entry.status));
  if (
    statuses.size !== 1 ||
    !["FAILED", "CANCELLED"].includes(transactions[0].status)
  )
    return pending(attempt, "ambiguous_query", true);
  return recordTerminal(
    attempt,
    transactions[0].status as "FAILED" | "CANCELLED",
  );
}
