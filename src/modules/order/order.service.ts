import mongoose from "mongoose";

import { Batch } from "../batch/batch.model.js";
import * as userService from "../user/user.service.js";
import { Order } from "./order.model.js";
import type { CreateOrderBody } from "./order.validation.js";

function httpError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}

export async function createOrder(userId: string, input: CreateOrderBody) {
  const buyer = await userService.getProfile(userId);
  if (buyer.role !== "user") throw httpError(403, "Forbidden");
  if (!buyer.name || !buyer.email) {
    throw httpError(400, "Buyer name and email are required");
  }

  const session = await mongoose.startSession();
  try {
    return await session.withTransaction(async () => {
      const day = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Dhaka",
      }).format(new Date());
      const startOfToday = new Date(`${day}T00:00:00+06:00`);
      const batch = await Batch.findById(input.batchId).session(session).lean();
      if (!batch) throw httpError(404, "Batch not found");
      if (batch.status !== "open") throw httpError(409, "Batch is not open");
      if (batch.harvestDate < startOfToday)
        throw httpError(409, "Harvest date has passed");
      if (input.quantityKg < batch.minOrderKg) {
        throw httpError(400, "Quantity is below the minimum order kg");
      }
      if (input.quantityKg > batch.availableKg) {
        throw httpError(409, "Insufficient available stock");
      }

      // A real write takes a document lock, so cancellation/deletion and
      // pricing edits cannot race the snapshot and order insert. Stock stays
      // unchanged; pending orders do not reserve any quantity.
      const locked = await Batch.updateOne(
        { _id: batch._id, status: "open" },
        { $inc: { __v: 1 } },
        { session },
      );
      if (locked.matchedCount !== 1)
        throw httpError(409, "Batch changed while ordering");

      const amount = input.quantityKg * batch.pricePerKg + batch.deliveryCharge;
      const totalAmount =
        Math.round((amount + Number.EPSILON * Math.max(1, amount)) * 100) / 100;
      if (
        !Number.isFinite(totalAmount) ||
        totalAmount <= 0 ||
        amount * 100 > Number.MAX_SAFE_INTEGER
      ) {
        throw httpError(400, "Invalid order total");
      }
      const [order] = await Order.create(
        [
          {
            batchId: batch._id,
            batchTitle: batch.title,
            cropName: batch.cropName,
            image: batch.image,
            harvestDate: batch.harvestDate,
            operatorEmail: batch.operatorEmail,
            farmName: batch.farmName,
            buyerName: buyer.name,
            buyerEmail: buyer.email,
            buyerPhone: input.buyerPhone,
            deliveryAddress: input.deliveryAddress,
            deliveryDistrict: input.deliveryDistrict,
            quantityKg: input.quantityKg,
            pricePerKg: batch.pricePerKg,
            deliveryCharge: batch.deliveryCharge,
            totalAmount,
            status: "pending",
            paymentStatus: "unpaid",
            createdAt: new Date(),
          },
        ],
        { session },
      );
      return order.toObject();
    });
  } finally {
    await session.endSession();
  }
}
