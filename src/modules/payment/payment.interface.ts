import type { Types } from "mongoose";
import type { SettlementReason } from "./checkout-attempt.model.js";

export type PaymentAttemptStatus = "VALID" | "FAILED" | "CANCELLED";

// Shape of one document in the `payments` collection.
export interface IPayment {
  orderId: Types.ObjectId;
  batchId: Types.ObjectId;
  tranId: string;
  provider?: "sslcommerz" | "stripe";
  valId?: string;
  amount: number;
  currency: string;
  status: PaymentAttemptStatus;
  cardType?: string;
  buyerEmail: string;
  operatorEmail: string;
  cropName: string;
  createdAt: Date;
  settlementOutcome?: "settled" | "refund_pending";
  settlementReason?: SettlementReason;
}
