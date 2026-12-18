import mongoose from "mongoose";

export const settlementOutcomes = [
  "settled",
  "refund_pending",
  "manual_review",
  "verification_mismatch",
  "verification_failed",
] as const;
export type SettlementOutcome = (typeof settlementOutcomes)[number];
export const settlementReasons = [
  "provider_conflict",
  "fulfilled",
  "risk_review",
  "transaction_mismatch",
  "amount_mismatch",
  "currency_mismatch",
  "validation_mismatch",
  "verification_rejected",
  "verification_unavailable",
  "invalid_verification",
  "batch_unavailable",
  "order_ineligible",
  "order_already_paid",
  "order_missing",
  "order_changed",
  "existing_payment",
  "terminal_payment_conflict",
] as const;
export type SettlementReason = (typeof settlementReasons)[number];

export interface ICheckoutAttempt {
  // One current checkout coordinator per order. Built-in _id uniqueness is
  // the concurrency lock; correctness does not depend on auto-created indexes.
  _id: mongoose.Types.ObjectId;
  provider?: "sslcommerz" | "stripe";
  attemptId?: string;
  sessionId?: string;
  paymentIntentId?: string;
  stripeEventId?: string;
  buyerEmail: string;
  tranId: string;
  amount: number;
  currency: "BDT";
  state:
    | "initiating"
    | "ready"
    | "uncertain"
    | "rejected"
    | "settled"
    | "refund_pending"
    | "failed"
    | "cancelled"
    | "review";
  callbackOutcome?: "failed" | "cancelled" | "pending";
  callbackReason?:
    | "verified_failed"
    | "verified_cancelled"
    | "provider_pending"
    | "query_unavailable"
    | "identity_mismatch"
    | "ambiguous_query"
    | "payment_conflict"
    | "order_missing";
  callbackAt?: Date;
  settlementOutcome?: SettlementOutcome;
  settlementReason?: SettlementReason;
  settlementVersion?: number;
  settlementAt?: Date;
  verifiedPayment?: {
    valId: string;
    bankTranId: string;
    amount: number;
    currency: "BDT";
    riskLevel: 0 | 1;
  };
  orderSnapshot?: {
    batchId: mongoose.Types.ObjectId;
    operatorEmail: string;
    cropName: string;
  };
  sessionKey?: string;
  gatewayUrl?: string;
  reusableUntil?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const checkoutAttemptSchema = new mongoose.Schema<ICheckoutAttempt>(
  {
    _id: { type: mongoose.Schema.Types.ObjectId, required: true, ref: "Order" },
    provider: { type: String, enum: ["sslcommerz", "stripe"] },
    attemptId: String,
    sessionId: String,
    paymentIntentId: String,
    stripeEventId: String,
    buyerEmail: { type: String, required: true },
    tranId: { type: String, required: true },
    amount: { type: Number, required: true, min: 10, max: 500_000 },
    currency: { type: String, enum: ["BDT"], required: true },
    state: {
      type: String,
      enum: [
        "initiating",
        "ready",
        "uncertain",
        "rejected",
        "settled",
        "refund_pending",
        "failed",
        "cancelled",
        "review",
      ],
      required: true,
    },
    sessionKey: { type: String, select: false },
    gatewayUrl: String,
    reusableUntil: Date,
    callbackOutcome: { type: String, enum: ["failed", "cancelled", "pending"] },
    callbackReason: {
      type: String,
      enum: [
        "verified_failed",
        "verified_cancelled",
        "provider_pending",
        "query_unavailable",
        "identity_mismatch",
        "ambiguous_query",
        "payment_conflict",
        "order_missing",
      ],
    },
    callbackAt: Date,
    settlementOutcome: { type: String, enum: settlementOutcomes },
    settlementReason: { type: String, enum: settlementReasons },
    settlementVersion: { type: Number, default: 0 },
    settlementAt: Date,
    verifiedPayment: {
      type: new mongoose.Schema(
        {
          valId: { type: String, required: true },
          bankTranId: { type: String, required: true },
          amount: { type: Number, required: true },
          currency: { type: String, enum: ["BDT"], required: true },
          riskLevel: { type: Number, enum: [0, 1], required: true },
        },
        { _id: false },
      ),
      select: false,
    },
    orderSnapshot: {
      type: new mongoose.Schema(
        {
          batchId: { type: mongoose.Schema.Types.ObjectId, required: true },
          operatorEmail: { type: String, required: true },
          cropName: { type: String, required: true },
        },
        { _id: false },
      ),
    },
    createdAt: { type: Date, required: true },
    updatedAt: { type: Date, required: true },
  },
  { collection: "checkoutAttempts" },
);

checkoutAttemptSchema.index({ tranId: 1 });

export const CheckoutAttempt = mongoose.model<ICheckoutAttempt>(
  "CheckoutAttempt",
  checkoutAttemptSchema,
);
