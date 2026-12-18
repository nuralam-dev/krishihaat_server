import mongoose from "mongoose";

import type { IOrder, OrderStatus, PaymentStatus } from "./order.interface.js";

export const statuses: OrderStatus[] = [
  "pending",
  "confirmed",
  "dispatched",
  "delivered",
  "failed",
  "cancelled",
];

export const paymentStatuses: PaymentStatus[] = ["unpaid", "paid", "refund_pending"];

const orderSchema = new mongoose.Schema<IOrder>(
  {
    batchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Batch",
      required: [true, "Batch is required"],
    },
    // Product and price fields are snapshots of the batch at order time.
    batchTitle: {
      type: String,
      required: [true, "Batch title is required"],
      trim: true,
    },
    cropName: {
      type: String,
      required: [true, "Crop name is required"],
      trim: true,
    },
    image: {
      type: String,
      required: [true, "Image is required"],
      trim: true,
    },
    harvestDate: {
      type: Date,
      required: [true, "Harvest date is required"],
    },
    operatorEmail: {
      type: String,
      required: [true, "Operator email is required"],
      trim: true,
    },
    farmName: {
      type: String,
      required: [true, "Farm name is required"],
      trim: true,
    },
    buyerName: {
      type: String,
      required: [true, "Buyer name is required"],
      trim: true,
    },
    buyerEmail: {
      type: String,
      required: [true, "Buyer email is required"],
      trim: true,
    },
    buyerPhone: {
      type: String,
      required: [true, "Buyer phone is required"],
      trim: true,
    },
    deliveryAddress: {
      type: String,
      required: [true, "Delivery address is required"],
      trim: true,
    },
    deliveryDistrict: {
      type: String,
      required: [true, "Delivery district is required"],
      trim: true,
    },
    // Optional for legacy orders; required by the payment gateway at checkout.
    deliveryPostcode: {
      type: String,
      trim: true,
      match: [/^\d{4}$/, "Delivery postcode must contain exactly 4 digits"],
    },
    quantityKg: {
      type: Number,
      required: [true, "Quantity is required"],
      validate: {
        validator: (value: number) => Number.isInteger(value) && value > 0,
        message: "Quantity must be a positive whole number",
      },
    },
    pricePerKg: {
      type: Number,
      required: [true, "Price per kg is required"],
      validate: {
        validator: (value: number) => value > 0,
        message: "Price per kg must be greater than 0",
      },
    },
    deliveryCharge: {
      type: Number,
      required: [true, "Delivery charge is required"],
      validate: {
        validator: (value: number) => value >= 0,
        message: "Delivery charge cannot be negative",
      },
    },
    // The order service calculates this before saving the document.
    totalAmount: {
      type: Number,
      required: [true, "Total amount is required"],
      validate: {
        validator: (value: number) => value > 0,
        message: "Total amount must be greater than 0",
      },
    },
    status: {
      type: String,
      enum: {
        values: statuses,
        message:
          "Status must be pending, confirmed, dispatched, delivered, failed or cancelled",
      },
      default: "pending",
      required: [true, "Status is required"],
    },
    paymentStatus: {
      type: String,
      enum: {
        values: paymentStatuses,
        message: "Payment status must be unpaid, paid or refund_pending",
      },
      default: "unpaid",
      required: [true, "Payment status is required"],
    },
    createdAt: {
      type: Date,
      default: Date.now,
      required: [true, "Created date is required"],
    },
  },
  { collection: "orders" },
);

orderSchema.index({ buyerEmail: 1 });
orderSchema.index({ operatorEmail: 1 });
orderSchema.index({ batchId: 1, status: 1 });
orderSchema.index({ status: 1, paymentStatus: 1 });
orderSchema.index({ createdAt: -1 });

export const Order = mongoose.model<IOrder>("Order", orderSchema);
