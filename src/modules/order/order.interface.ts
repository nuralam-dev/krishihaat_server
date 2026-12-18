import type { Types } from "mongoose";

export type OrderStatus =
  "pending" | "confirmed" | "dispatched" | "delivered" | "failed" | "cancelled";

export type PaymentStatus = "unpaid" | "paid" | "refund_pending";

// Shape of one document in the `orders` collection.
export interface IOrder {
  batchId: Types.ObjectId;
  batchTitle: string;
  cropName: string;
  image: string;
  harvestDate: Date;
  operatorEmail: string;
  farmName: string;
  buyerName: string;
  buyerEmail: string;
  buyerPhone: string;
  deliveryAddress: string;
  deliveryDistrict: string;
  // Required on new order requests; optional for stored legacy orders.
  deliveryPostcode?: string;
  quantityKg: number;
  pricePerKg: number;
  deliveryCharge: number;
  totalAmount: number;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  createdAt: Date;
}
