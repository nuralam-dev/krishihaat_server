import { ObjectId } from "mongodb";
import type { QueryFilter } from "mongoose";

import { Batch } from "../batch/batch.model.js";
import { Crop } from "./crop.model.js";
import type { ICrop } from "./crop.interface.js";
import type { CreateCropBody, UpdateCropBody } from "./crop.validation.js";

// Crop names are unique without regard to case (see crop.model.ts).
const nameCollation = { locale: "en", strength: 2 };

function httpError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}

function isDuplicateKey(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === 11000
  );
}

async function assertNameFree(name: string, excludeId?: string): Promise<void> {
  const existing = await Crop.findOne({ name }).collation(nameCollation).lean();
  if (existing && String(existing._id) !== excludeId) {
    throw httpError(409, "A crop with this name already exists");
  }
}

export async function listActiveCrops() {
  return Crop.find({ isActive: true }).sort({ name: 1 }).lean();
}

export async function listAllCrops() {
  return Crop.find().sort({ name: 1 }).lean();
}

export async function getCrop(id: string, activeOnly: boolean) {
  const filter: QueryFilter<ICrop> = { _id: new ObjectId(id) };
  if (activeOnly) filter.isActive = true;

  const crop = await Crop.findOne(filter).lean();
  if (!crop) throw httpError(404, "Crop not found");
  return crop;
}

export async function createCrop(body: CreateCropBody) {
  await assertNameFree(body.name);

  try {
    const crop = await Crop.create({
      ...body,
      isActive: body.isActive ?? true,
      createdAt: new Date(),
    });
    return crop.toObject();
  } catch (error) {
    if (isDuplicateKey(error)) {
      throw httpError(409, "A crop with this name already exists");
    }
    throw error;
  }
}

export async function updateCrop(id: string, patch: UpdateCropBody) {
  const existing = await Crop.findById(id).lean();
  if (!existing) throw httpError(404, "Crop not found");

  if (patch.name !== undefined) await assertNameFree(patch.name, id);

  const updated = await Crop.findByIdAndUpdate(
    id,
    { $set: patch },
    { returnDocument: "after", runValidators: true },
  ).lean();
  if (!updated) throw httpError(404, "Crop not found");
  return updated;
}

export async function deleteCrop(id: string) {
  const existing = await Crop.findById(id).lean();
  if (!existing) throw httpError(404, "Crop not found");

  const referenced = await Batch.exists({ cropId: new ObjectId(id) });
  if (referenced) {
    throw httpError(409, "Crop is referenced by a batch and cannot be deleted");
  }

  await Crop.deleteOne({ _id: new ObjectId(id) });
}
