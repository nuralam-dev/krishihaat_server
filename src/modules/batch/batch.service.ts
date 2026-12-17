import { ObjectId } from "mongodb";

import { Crop } from "../crop/crop.model.js";
import * as userService from "../user/user.service.js";
import { Batch } from "./batch.model.js";
import type { CreateBatchBody } from "./batch.validation.js";

function httpError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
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
