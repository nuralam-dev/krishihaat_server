import mongoose from "mongoose";

import type { IPayment, PaymentAttemptStatus } from "./payment.interface.js";
import { settlementReasons } from "./checkout-attempt.model.js";

export const statuses: PaymentAttemptStatus[] = [
  "VALID",
  "FAILED",
  "CANCELLED",
];

const paymentSchema = new mongoose.Schema<IPayment>(
  {
    orderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Order",
      required: [true, "Order is required"],
    },
    batchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Batch",
      required: [true, "Batch is required"],
    },
    tranId: {
      type: String,
      required: [true, "Transaction id is required"],
      trim: true,
      validate: {
        validator: function (this: unknown, value: string) {
          const { provider } = this as Partial<IPayment>;
          return provider !== "stripe" || /^pi_[a-zA-Z0-9]+$/.test(value);
        },
        message: "Stripe transaction id must be a payment intent id",
      },
    },
    provider: { type: String, enum: ["sslcommerz", "stripe"] },
    valId: {
      type: String,
      trim: true,
      // The gateway only returns a validation id for successful payments.
      required: [
        function (this: IPayment) {
          return this.status === "VALID" && this.provider !== "stripe";
        },
        "Validation id is required for VALID payments",
      ],
    },
    amount: {
      type: Number,
      required: [true, "Amount is required"],
      validate: {
        validator: (value: number) => value > 0,
        message: "Amount must be greater than 0",
      },
    },
    currency: {
      type: String,
      required: [true, "Currency is required"],
      trim: true,
      default: "BDT",
    },
    status: {
      type: String,
      enum: {
        values: statuses,
        message: "Status must be VALID, FAILED or CANCELLED",
      },
      required: [true, "Status is required"],
    },
    // Optional: not every gateway response includes the card type.
    cardType: {
      type: String,
      trim: true,
    },
    buyerEmail: {
      type: String,
      required: [true, "Buyer email is required"],
      trim: true,
    },
    operatorEmail: {
      type: String,
      required: [true, "Operator email is required"],
      trim: true,
    },
    cropName: {
      type: String,
      required: [true, "Crop name is required"],
      trim: true,
    },
    createdAt: {
      type: Date,
      default: Date.now,
      required: [true, "Created date is required"],
    },
    settlementOutcome: { type: String, enum: ["settled", "refund_pending"] },
    settlementReason: { type: String, enum: settlementReasons },
  },
  { collection: "payments" },
);

// Failed and cancelled attempts stay in the collection, so tranId is the only
// unique key - one order can have several payment attempts.
paymentSchema.index({ tranId: 1 }, { unique: true });
paymentSchema.index({ orderId: 1 });
paymentSchema.index({ batchId: 1 });
paymentSchema.index({ buyerEmail: 1 });
paymentSchema.index({ operatorEmail: 1 });
paymentSchema.index({ status: 1, createdAt: -1 });

export const Payment = mongoose.model<IPayment>("Payment", paymentSchema);
