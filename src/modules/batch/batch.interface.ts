import type { Types } from "mongoose";

import type { CropCategory } from "../crop/crop.interface.js";

export type BatchStatus = "open" | "dispatched" | "delivered" | "cancelled";

// Shape of one document in the `batches` collection.
export interface IBatch {
  cropId: Types.ObjectId;
  cropName: string;
  title: string;
  description: string;
  image: string;
  district: string;
  category: CropCategory;
  harvestDate: Date;
  totalKg: number;
  minOrderKg: number;
  availableKg: number;
  pricePerKg: number;
  deliveryCharge: number;
  operatorName: string;
  operatorEmail: string;
  farmName: string;
  status: BatchStatus;
  createdAt: Date;
}
