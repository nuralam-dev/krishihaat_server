import type { Types } from "mongoose";

export type PaymentAttemptStatus = "VALID" | "FAILED" | "CANCELLED";

// Shape of one document in the `payments` collection.
export interface IPayment {
  orderId: Types.ObjectId;
  batchId: Types.ObjectId;
  tranId: string;
  valId: string;
  amount: number;
  currency: string;
  status: PaymentAttemptStatus;
  cardType?: string;
  buyerEmail: string;
  operatorEmail: string;
  cropName: string;
  createdAt: Date;
}
