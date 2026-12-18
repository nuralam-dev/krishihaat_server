import mongoose from "mongoose";
import { z } from "zod";

import { Batch } from "../batch/batch.model.js";
import { Order } from "../order/order.model.js";
import { CheckoutAttempt } from "./checkout-attempt.model.js";
import type {
  ICheckoutAttempt,
  SettlementOutcome,
  SettlementReason,
} from "./checkout-attempt.model.js";
import { Payment } from "./payment.model.js";
import { PaymentGatewayError, validatePayment } from "./payment.gateway.js";

type Session = mongoose.mongo.ClientSession;
const verifiedSchema = z.object({
  status: z.enum(["VALID", "VALIDATED"]),
  tranId: z.string().min(1).max(30),
  valId: z.string().min(1).max(50),
  amount: z.number().finite().positive(),
  currency: z.string(),
  bankTranId: z.string().min(1).max(100),
  cardType: z.string().max(100).optional(),
  riskLevel: z.union([z.literal(0), z.literal(1)]),
});
type VerifiedPayment = z.infer<typeof verifiedSchema>;

export interface SettlementResult {
  orderId: string;
  tranId: string;
  outcome: SettlementOutcome;
  reason: SettlementReason;
  duplicate: boolean;
}

class SettlementError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function httpError(status: number, message: string): SettlementError {
  return new SettlementError(status, message);
}

function result(
  attempt: ICheckoutAttempt,
  outcome: SettlementOutcome,
  reason: SettlementReason,
  duplicate = false,
): SettlementResult {
  return {
    orderId: String(attempt._id),
    tranId: attempt.tranId,
    outcome,
    reason,
    duplicate,
  };
}

function mismatch(
  attempt: ICheckoutAttempt,
  verified: VerifiedPayment,
  valId: string,
): SettlementReason | undefined {
  if (verified.tranId !== attempt.tranId) return "transaction_mismatch";
  if (verified.valId !== valId) return "validation_mismatch";
  if (verified.currency !== "BDT" || attempt.currency !== "BDT")
    return "currency_mismatch";
  // Compare actual stored numbers, never round two different amounts to equality.
  if (!Number.isFinite(attempt.amount) || verified.amount !== attempt.amount)
    return "amount_mismatch";
}

async function recordVerificationIssue(
  attempt: ICheckoutAttempt,
  outcome: "verification_mismatch" | "verification_failed",
  reason: SettlementReason,
) {
  await CheckoutAttempt.updateOne(
    {
      _id: attempt._id,
      tranId: attempt.tranId,
      settlementOutcome: {
        $nin: ["settled", "refund_pending", "manual_review"],
      },
    },
    {
      $set: {
        state: "review",
        settlementOutcome: outcome,
        settlementReason: reason,
        settlementAt: new Date(),
        updatedAt: new Date(),
      },
    },
    { runValidators: true },
  );
  return result(attempt, outcome, reason);
}

async function finish(
  attempt: ICheckoutAttempt,
  verified: VerifiedPayment,
  outcome: "settled" | "refund_pending" | "manual_review",
  reason: SettlementReason,
  session: Session,
  duplicate = false,
) {
  const saved = await CheckoutAttempt.updateOne(
    { _id: attempt._id, tranId: attempt.tranId },
    {
      $set: {
        state: outcome === "manual_review" ? "review" : outcome,
        settlementOutcome: outcome,
        settlementReason: reason,
        settlementAt: new Date(),
        updatedAt: new Date(),
        verifiedPayment: {
          valId: verified.valId,
          bankTranId: verified.bankTranId,
          amount: verified.amount,
          currency: "BDT",
          riskLevel: verified.riskLevel,
        },
      },
      $unset: { reusableUntil: 1 },
    },
    { session, runValidators: true },
  );
  if (saved.matchedCount !== 1) throw new Error("Settlement claim changed");
  return result(attempt, outcome, reason, duplicate);
}

/** Callback callers supply identifiers only; amount and status come from verification. */
export async function settlePayment(
  tranId: string,
  valId: string,
): Promise<SettlementResult> {
  try {
    return await settleVerifiedPayment(tranId, valId);
  } catch (error) {
    if (error instanceof SettlementError) throw error;
    throw httpError(
      503,
      "Payment settlement could not be committed; retry or reconcile",
    );
  }
}

async function settleVerifiedPayment(
  tranId: string,
  valId: string,
): Promise<SettlementResult> {
  if (
    !z.string().trim().min(1).max(30).safeParse(tranId).success ||
    !z.string().trim().min(1).max(50).safeParse(valId).success
  ) {
    throw httpError(400, "Invalid payment identifiers");
  }
  tranId = tranId.trim();
  valId = valId.trim();
  const stored = await CheckoutAttempt.findOne({ tranId }).lean();
  if (!stored) throw httpError(404, "Checkout attempt not found");
  if (stored.provider === "stripe")
    throw httpError(409, "Checkout provider conflict");

  let raw: unknown;
  try {
    // Keep network I/O outside the retryable MongoDB transaction.
    raw = await validatePayment(valId);
  } catch (error) {
    const reason =
      error instanceof PaymentGatewayError && error.code === "PROVIDER_REJECTED"
        ? "verification_rejected"
        : "verification_unavailable";
    return recordVerificationIssue(stored, "verification_failed", reason);
  }
  const parsed = verifiedSchema.safeParse(raw);
  if (!parsed.success)
    return recordVerificationIssue(
      stored,
      "verification_mismatch",
      "invalid_verification",
    );
  const verified = parsed.data;
  const issue = mismatch(stored, verified, valId);
  if (issue)
    return recordVerificationIssue(stored, "verification_mismatch", issue);

  const session = await mongoose.startSession();
  try {
    const settled = await session.withTransaction(
      async () => {
        const attempt = await CheckoutAttempt.findOne({
          _id: stored._id,
          tranId,
        })
          .session(session)
          .lean();
        if (!attempt)
          throw httpError(
            409,
            "Checkout attempt changed; reconciliation required",
          );
        if (mismatch(attempt, verified, valId))
          throw httpError(
            409,
            "Checkout attempt changed; reconciliation required",
          );
        if (
          attempt.settlementOutcome === "settled" ||
          attempt.settlementOutcome === "refund_pending" ||
          attempt.settlementOutcome === "manual_review"
        ) {
          return result(
            attempt,
            attempt.settlementOutcome,
            attempt.settlementReason!,
            true,
          );
        }
        // A real write serializes callbacks for this order. Concurrent transactions
        // conflict here and the driver retries against the committed outcome.
        const lock = await CheckoutAttempt.updateOne(
          { _id: attempt._id, tranId },
          {
            $inc: { settlementVersion: 1 },
            $set: { state: "review", updatedAt: new Date() },
          },
          { session },
        );
        if (lock.matchedCount !== 1)
          throw new Error("Settlement claim changed");
        if (verified.riskLevel === 1)
          return finish(
            attempt,
            verified,
            "manual_review",
            "risk_review",
            session,
          );

        const existing = await Payment.findOne({ tranId })
          .session(session)
          .lean();
        if (existing) {
          // Never overwrite FAILED/CANCELLED records or infer that an old VALID
          // record without settlement metadata still needs stock deducted.
          if (
            existing.status === "VALID" &&
            existing.valId === verified.valId &&
            String(existing.orderId) === String(attempt._id) &&
            existing.amount === verified.amount &&
            existing.currency === "BDT" &&
            existing.buyerEmail === attempt.buyerEmail &&
            (existing.settlementOutcome === "settled" ||
              existing.settlementOutcome === "refund_pending")
          ) {
            return finish(
              attempt,
              verified,
              existing.settlementOutcome,
              existing.settlementReason ?? "existing_payment",
              session,
              true,
            );
          }
          return finish(
            attempt,
            verified,
            "manual_review",
            existing.status === "VALID"
              ? "existing_payment"
              : "terminal_payment_conflict",
            session,
          );
        }

        const order = await Order.findById(attempt._id).session(session).lean();
        const metadata = attempt.orderSnapshot ?? order;
        // Legacy attempts may lack the snapshot needed for a complete receipt.
        // Keep verified money evidence for review rather than fabricate fields.
        if (!metadata)
          return finish(
            attempt,
            verified,
            "manual_review",
            "order_missing",
            session,
          );
        if (order && order.buyerEmail !== attempt.buyerEmail) {
          return finish(
            attempt,
            verified,
            "manual_review",
            "order_changed",
            session,
          );
        }
        const orderChanged =
          order &&
          (order.totalAmount !== attempt.amount ||
            (attempt.orderSnapshot &&
              String(order.batchId) !== String(attempt.orderSnapshot.batchId)));

        await Payment.create(
          [
            {
              orderId: attempt._id,
              batchId: metadata.batchId,
              tranId,
              valId: verified.valId,
              amount: attempt.amount,
              currency: "BDT",
              status: "VALID",
              cardType: verified.cardType,
              buyerEmail: attempt.buyerEmail,
              operatorEmail: metadata.operatorEmail,
              cropName: metadata.cropName,
              createdAt: new Date(),
            },
          ],
          { session },
        );

        let outcome: "settled" | "refund_pending" = "refund_pending";
        let reason: SettlementReason = !order
          ? "order_missing"
          : order.paymentStatus === "paid"
            ? "order_already_paid"
            : orderChanged
              ? "order_changed"
              : "order_ineligible";
        if (
          order &&
          order.status === "pending" &&
          order.paymentStatus === "unpaid" &&
          !orderChanged &&
          Number.isSafeInteger(order.quantityKg) &&
          order.quantityKg > 0
        ) {
          const changed = await Order.updateOne(
            {
              _id: order._id,
              status: "pending",
              paymentStatus: "unpaid",
              buyerEmail: attempt.buyerEmail,
              totalAmount: attempt.amount,
            },
            { $set: { status: "confirmed", paymentStatus: "paid" } },
            { session, runValidators: true },
          );
          if (changed.matchedCount !== 1)
            throw new Error("Order changed during settlement");
          const stock = await Batch.updateOne(
            {
              _id: order.batchId,
              status: "open",
              harvestDate: { $gt: new Date() },
              availableKg: { $gte: order.quantityKg },
            },
            { $inc: { availableKg: -order.quantityKg } },
            { session },
          );
          if (stock.matchedCount === 1) {
            outcome = "settled";
            reason = "fulfilled";
          } else {
            // Intermediate writes are invisible until commit. Restore the original
            // order status while flagging the verified money for a future refund.
            const restored = await Order.updateOne(
              { _id: order._id, paymentStatus: "paid" },
              {
                $set: { status: order.status, paymentStatus: "refund_pending" },
              },
              { session, runValidators: true },
            );
            if (restored.matchedCount !== 1)
              throw new Error("Order changed during settlement");
            reason = "batch_unavailable";
          }
        } else if (order && order.paymentStatus === "unpaid") {
          const flagged = await Order.updateOne(
            {
              _id: order._id,
              paymentStatus: "unpaid",
              status: order.status,
            },
            { $set: { paymentStatus: "refund_pending" } },
            { session, runValidators: true },
          );
          if (flagged.matchedCount !== 1)
            throw new Error("Order changed during settlement");
        }
        // Already paid/refund_pending orders and terminal order states are preserved.
        const receipt = await Payment.updateOne(
          { tranId, status: "VALID" },
          {
            $set: { settlementOutcome: outcome, settlementReason: reason },
          },
          { session, runValidators: true },
        );
        if (receipt.matchedCount !== 1)
          throw new Error("Payment receipt changed");
        return finish(attempt, verified, outcome, reason, session);
      },
      { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } },
    );
    if (!settled) throw new Error("Settlement did not commit");
    return settled;
  } catch {
    // A transaction failure must remain retryable. Do not record a successful
    // or refund outcome outside the transaction, or leak driver/provider errors.
    throw httpError(
      503,
      "Payment settlement could not be committed; retry or reconcile",
    );
  } finally {
    await session.endSession();
  }
}
