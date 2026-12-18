import mongoose from "mongoose";

import { Batch } from "../batch/batch.model.js";
import * as userService from "../user/user.service.js";
import { Order } from "./order.model.js";
import type { IOrder } from "./order.interface.js";
import type { CreateOrderBody, MyOrdersQuery, OperatorOrdersQuery } from "./order.validation.js";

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
            deliveryPostcode: input.deliveryPostcode,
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

// Explicitly allowlist operator-facing order snapshots and buyer delivery info.
const operatorOrderProjection = {
  _id: 1,
  batchId: 1,
  batchTitle: 1,
  cropName: 1,
  buyerName: 1,
  buyerEmail: 1,
  buyerPhone: 1,
  deliveryAddress: 1,
  deliveryDistrict: 1,
  quantityKg: 1,
  pricePerKg: 1,
  deliveryCharge: 1,
  totalAmount: 1,
  status: 1,
  paymentStatus: 1,
  createdAt: 1,
};

export async function listOperatorOrders(
  operatorEmail: string,
  query: OperatorOrdersQuery,
) {
  const filter: mongoose.QueryFilter<IOrder> = { operatorEmail };
  if (query.status) filter.status = query.status;
  if (query.paymentStatus) filter.paymentStatus = query.paymentStatus;

  const [data, total] = await Promise.all([
    Order.find(filter, operatorOrderProjection)
      .sort({ createdAt: -1, _id: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean(),
    Order.countDocuments(filter),
  ]);
  return {
    data,
    meta: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
    },
  };
}

const myOrderProjection = {
  _id: 1,
  batchId: 1,
  image: 1,
  batchTitle: 1,
  cropName: 1,
  farmName: 1,
  quantityKg: 1,
  pricePerKg: 1,
  deliveryCharge: 1,
  totalAmount: 1,
  harvestDate: 1,
  status: 1,
  paymentStatus: 1,
  createdAt: 1,
};

export async function listMyOrders(buyerEmail: string, query: MyOrdersQuery) {
  const filter: mongoose.QueryFilter<IOrder> = { buyerEmail };
  if (query.status) filter.status = query.status;

  const [data, total] = await Promise.all([
    Order.find(filter, myOrderProjection)
      .sort({ createdAt: -1, _id: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean(),
    Order.countDocuments(filter),
  ]);
  return {
    data,
    meta: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
    },
  };
}
