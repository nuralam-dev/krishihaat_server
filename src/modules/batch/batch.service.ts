import { ObjectId } from "mongodb";
import type mongoose from "mongoose";

import { mongoClient } from "../../config/database.js";
import { Crop } from "../crop/crop.model.js";
import { Payment } from "../payment/payment.model.js";
import { Order } from "../order/order.model.js";
import * as userService from "../user/user.service.js";
import { Batch } from "./batch.model.js";
import type { BatchStatus, IBatch } from "./batch.interface.js";
import type {
  BatchOrdersQuery,
  CreateBatchBody,
  ListBatchesQuery,
  MyBatchesQuery,
  UpdateBatchBody,
  UpdateStatusBody,
} from "./batch.validation.js";

function httpError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}

function toObjectId(id: string): ObjectId {
  if (!/^[0-9a-f]{24}$/i.test(id)) throw httpError(400, "Invalid batch id");
  return new ObjectId(id);
}

// Ownership is decided by the email the batch was created with.
async function findOwnBatch(batchId: string, operatorEmail: string) {
  const id = toObjectId(batchId);

  const batch = await Batch.findById(id).lean();
  if (!batch) throw httpError(404, "Batch not found");
  if (batch.operatorEmail !== operatorEmail) {
    throw httpError(403, "Forbidden");
  }
  return { id, batch };
}

export async function createBatch(userId: string, input: CreateBatchBody) {
  const operator = await userService.getProfile(userId);
  if (!operator.name || !operator.farmName) {
    throw httpError(400, "Name and farm name are required to create a batch");
  }

  // Inactive crops are as unavailable as missing ones.
  const crop = await Crop.findOne({
    _id: new ObjectId(input.cropId),
    isActive: true,
  }).lean();
  if (!crop) throw httpError(404, "Crop not found");

  const batch = await Batch.create({
    cropId: crop._id,
    cropName: crop.name,
    title: input.title,
    description: input.description,
    image: input.image,
    district: input.district,
    category: crop.category,
    harvestDate: input.harvestDate,
    totalKg: input.totalKg,
    minOrderKg: input.minOrderKg,
    availableKg: input.totalKg,
    pricePerKg: input.pricePerKg,
    deliveryCharge: input.deliveryCharge,
    operatorName: operator.name,
    operatorEmail: operator.email,
    farmName: operator.farmName,
    status: "open",
    createdAt: new Date(),
  });

  return batch.toObject();
}

export async function updateBatch(
  batchId: string,
  operatorEmail: string,
  patch: UpdateBatchBody,
) {
  const { id, batch } = await findOwnBatch(batchId, operatorEmail);

  if (batch.status !== "open") {
    throw httpError(409, "Only open batches can be edited");
  }

  // Quantity already committed to orders; it never changes with the batch.
  const soldKg = batch.totalKg - batch.availableKg;
  const newTotalKg = patch.totalKg ?? batch.totalKg;
  const newMinOrderKg = patch.minOrderKg ?? batch.minOrderKg;

  if (newMinOrderKg > newTotalKg) {
    throw httpError(400, "Minimum order kg cannot exceed total kg");
  }
  if (newTotalKg < soldKg) {
    throw httpError(
      409,
      "Total kg cannot be less than the quantity already sold",
    );
  }

  const set: Partial<IBatch> = { availableKg: newTotalKg - soldKg };

  if (patch.cropId !== undefined) {
    const crop = await Crop.findOne({
      _id: new ObjectId(patch.cropId),
      isActive: true,
    }).lean();
    if (!crop) throw httpError(404, "Crop not found");
    set.cropId = crop._id;
    set.cropName = crop.name;
    set.category = crop.category;
    set.image = patch.image ?? crop.image;
  } else if (patch.image !== undefined) {
    set.image = patch.image;
  }

  if (patch.title !== undefined) set.title = patch.title;
  if (patch.description !== undefined) set.description = patch.description;
  if (patch.district !== undefined) set.district = patch.district;
  if (patch.harvestDate !== undefined) set.harvestDate = patch.harvestDate;
  if (patch.pricePerKg !== undefined) set.pricePerKg = patch.pricePerKg;
  if (patch.deliveryCharge !== undefined) {
    set.deliveryCharge = patch.deliveryCharge;
  }
  if (patch.totalKg !== undefined) set.totalKg = newTotalKg;
  if (patch.minOrderKg !== undefined) set.minOrderKg = newMinOrderKg;

  // The guard repeats the state read above, so a batch that changed in the
  // meantime never receives a stale stock calculation.
  const updated = await Batch.findOneAndUpdate(
    {
      _id: id,
      status: "open",
      totalKg: batch.totalKg,
      availableKg: batch.availableKg,
    },
    { $set: set },
    { returnDocument: "after" },
  );
  if (!updated) {
    throw httpError(409, "Batch changed while it was being updated");
  }
  return updated.toObject();
}

export async function deleteBatch(
  batchId: string,
  operatorEmail: string,
): Promise<void> {
  const { id } = await findOwnBatch(batchId, operatorEmail);

  // Confirmed, paid and fulfilled orders keep their history intact, so the
  // batch they point at has to stay.
  const blocking = await Order.exists({
    batchId: id,
    $or: [
      { status: { $in: ["confirmed", "dispatched", "delivered"] } },
      { paymentStatus: { $in: ["paid", "refund_pending"] } },
    ],
  });
  if (blocking) {
    throw httpError(
      409,
      "Batch has confirmed or fulfilled orders and cannot be deleted",
    );
  }

  const result = await Batch.deleteOne({ _id: id });
  if (result.deletedCount === 0) {
    throw httpError(404, "Batch not found");
  }
}

const allowedTransitions: Partial<Record<BatchStatus, BatchStatus[]>> = {
  open: ["dispatched", "cancelled"],
  dispatched: ["delivered"],
};

// The shared client is created from mongoose's own driver copy, so its
// sessions are mongoose's ClientSession type, not the top-level package's.
type TransactionSession = mongoose.mongo.ClientSession;

// Order states that follow a batch transition. Everything else keeps the
// state it already has.
async function propagateOrders(
  batchId: ObjectId,
  status: BatchStatus,
  session: TransactionSession,
): Promise<void> {
  if (status === "dispatched") {
    await Order.updateMany(
      { batchId, $or: [{ status: "confirmed" }, { paymentStatus: "paid" }] },
      { $set: { status: "dispatched" } },
      { session },
    );
    return;
  }

  if (status === "delivered") {
    await Order.updateMany(
      { batchId, $or: [{ status: "dispatched" }, { paymentStatus: "paid" }] },
      { $set: { status: "delivered" } },
      { session },
    );
    return;
  }

  // cancelled: money that may have to come back is flagged for a refund,
  // never refunded here - the gateway call belongs to the payment module.
  await Order.updateMany(
    { batchId, $or: [{ status: "confirmed" }, { paymentStatus: "paid" }] },
    { $set: { status: "cancelled", paymentStatus: "refund_pending" } },
    { session },
  );
  await Order.updateMany(
    { batchId, status: "pending", paymentStatus: "unpaid" },
    { $set: { status: "cancelled" } },
    { session },
  );
}

export async function updateBatchStatus(
  batchId: string,
  operatorEmail: string,
  nextStatus: UpdateStatusBody["status"],
): Promise<IBatch> {
  const { id, batch } = await findOwnBatch(batchId, operatorEmail);

  if (!allowedTransitions[batch.status]?.includes(nextStatus)) {
    throw httpError(
      409,
      `Cannot change batch status from ${batch.status} to ${nextStatus}`,
    );
  }

  const session = mongoClient.startSession() as unknown as TransactionSession;
  try {
    const updated = await session.withTransaction(async () => {
      // The filter repeats the status read above, so a batch that changed
      // in the meantime never receives a stale transition.
      const doc = await Batch.findOneAndUpdate(
        { _id: id, operatorEmail, status: batch.status },
        { $set: { status: nextStatus } },
        { session, returnDocument: "after" },
      );
      if (!doc) {
        throw httpError(409, "Batch status changed while it was being updated");
      }
      await propagateOrders(id, nextStatus, session);
      return doc;
    });

    if (!updated) {
      throw httpError(409, "Batch status changed while it was being updated");
    }
    return updated.toObject();
  } finally {
    await session.endSession();
  }
}

const publicProjection = { operatorEmail: 0 };
const pageSize = 9;

export async function listMyBatches(operatorEmail: string, query: MyBatchesQuery) {
  const filter = { operatorEmail };
  const [data, total] = await Promise.all([
    Batch.find(filter, publicProjection)
      .sort({ createdAt: -1, _id: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean(),
    Batch.countDocuments(filter),
  ]);
  return {
    data,
    meta: { page: query.page, limit: query.limit, total, totalPages: Math.ceil(total / query.limit) },
  };
}

export async function listBatches(query: ListBatchesQuery) {
  const filter: mongoose.QueryFilter<IBatch> = { status: "open" };
  if (query.search) {
    const escaped = query.search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const search = new RegExp(escaped, "i");
    filter.$or = [{ title: search }, { cropName: search }];
  }
  if (query.category) filter.category = query.category;
  if (query.district) filter.district = query.district;

  const sorts: Record<
    NonNullable<ListBatchesQuery["sort"]>,
    Record<string, mongoose.SortOrder>
  > = {
    "price-asc": { pricePerKg: 1, _id: -1 },
    "price-desc": { pricePerKg: -1, _id: -1 },
    "harvest-asc": { harvestDate: 1, _id: -1 },
  };
  const sort = query.sort
    ? sorts[query.sort]
    : { createdAt: -1 as const, _id: -1 as const };
  const [data, total] = await Promise.all([
    Batch.find(filter, publicProjection)
      .sort(sort)
      .skip((query.page - 1) * pageSize)
      .limit(pageSize)
      .lean(),
    Batch.countDocuments(filter),
  ]);
  return {
    data,
    meta: { page: query.page, total, totalPages: Math.ceil(total / pageSize) },
  };
}

export async function latestBatches() {
  // Harvest dates represent calendar days; today's harvest remains eligible
  // until midnight in Asia/Dhaka (UTC+06:00).
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Dhaka",
  }).format(new Date());
  const startOfToday = new Date(`${day}T00:00:00+06:00`);
  return Batch.find(
    {
      status: "open",
      availableKg: { $gt: 0 },
      harvestDate: { $gte: startOfToday },
    },
    publicProjection,
  )
    .sort({ createdAt: -1, _id: -1 })
    .limit(6)
    .lean();
}

export async function getBatch(batchId: string) {
  const batch = await Batch.findById(
    toObjectId(batchId),
    publicProjection,
  ).lean();
  if (!batch) throw httpError(404, "Batch not found");
  return batch;
}

export async function getMyBatch(batchId: string, operatorEmail: string) {
  const batch = await Batch.findOne({
    _id: toObjectId(batchId),
    operatorEmail,
  }, publicProjection).lean();
  if (!batch) throw httpError(404, "Batch not found");
  return batch;
}

// Keep the dashboard rules: paid confirmed/fulfilled kg, and successful
// payments counted once per order (including the earliest successful retry).
export async function listBatchOrders(batchId: string, operatorEmail: string, query: BatchOrdersQuery) {
  const { id, batch } = await findOwnBatch(batchId, operatorEmail);
  const scope = { batchId: id, operatorEmail };
  const [data, totalOrders, sold, revenue] = await Promise.all([
    Order.find(scope, {
      _id: 1, buyerName: 1, buyerPhone: 1, deliveryDistrict: 1,
      deliveryAddress: 1, quantityKg: 1, totalAmount: 1, status: 1, paymentStatus: 1,
    }).sort({ createdAt: -1, _id: -1 }).skip((query.page - 1) * query.limit).limit(query.limit).lean(),
    Order.countDocuments(scope),
    Order.aggregate<{ totalKgSold: number }>([
      { $match: { ...scope, status: { $in: ["confirmed", "dispatched", "delivered"] }, paymentStatus: "paid" } },
      { $group: { _id: null, totalKgSold: { $sum: "$quantityKg" } } },
    ]),
    Payment.aggregate<{ totalRevenue: number }>([
      { $match: { ...scope, status: "VALID" } },
      { $sort: { createdAt: 1, _id: 1 } },
      { $group: { _id: "$orderId", amount: { $first: "$amount" } } },
      { $group: { _id: null, totalRevenue: { $sum: "$amount" } } },
    ]),
  ]);
  const kg = sold[0]?.totalKgSold ?? 0;
  return {
    data,
    meta: { page: query.page, limit: query.limit, total: totalOrders, totalPages: Math.ceil(totalOrders / query.limit) },
    summary: {
      totalOrders,
      totalKgSold: Math.round((kg + Number.EPSILON * Math.max(1, Math.abs(kg))) * 100) / 100,
      availableKg: batch.availableKg,
      totalRevenue: revenue[0]?.totalRevenue ?? 0,
    },
  };
}
