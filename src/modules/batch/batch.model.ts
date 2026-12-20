import mongoose from "mongoose";

import type { CropCategory } from "../crop/crop.interface.js";
import type { BatchStatus, IBatch } from "./batch.interface.js";

const categories: CropCategory[] = [
  "Fruit",
  "Vegetable",
  "Rice & Grain",
  "Fish",
  "Honey & Dairy",
  "Spice",
];

// Exported for query validation in sibling modules (admin status filters).
export const statuses: BatchStatus[] = [
  "open",
  "dispatched",
  "delivered",
  "cancelled",
];

const batchSchema = new mongoose.Schema<IBatch>(
  {
    cropId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Crop",
      required: [true, "Crop is required"],
    },
    cropName: {
      type: String,
      required: [true, "Crop name is required"],
      trim: true,
    },
    title: {
      type: String,
      required: [true, "Title is required"],
      trim: true,
    },
    description: {
      type: String,
      required: [true, "Description is required"],
      trim: true,
    },
    image: {
      type: String,
      required: [true, "Image is required"],
      trim: true,
    },
    district: {
      type: String,
      required: [true, "District is required"],
      trim: true,
    },
    category: {
      type: String,
      enum: {
        values: categories,
        message: "Category must be a valid crop category",
      },
      required: [true, "Category is required"],
    },
    // No minimum date: harvest dates in the past are allowed.
    harvestDate: {
      type: Date,
      required: [true, "Harvest date is required"],
    },
    totalKg: {
      type: Number,
      required: [true, "Total kg is required"],
      validate: {
        validator: (value: number) => value > 0,
        message: "Total kg must be greater than 0",
      },
    },
    minOrderKg: {
      type: Number,
      required: [true, "Min order kg is required"],
      validate: {
        validator: function (this: unknown, value: number) {
          const { totalKg } = this as Partial<IBatch>;
          return value > 0 && (totalKg === undefined || value <= totalKg);
        },
        message:
          "Min order kg must be greater than 0 and no more than total kg",
      },
    },
    availableKg: {
      type: Number,
      required: [true, "Available kg is required"],
      validate: {
        validator: function (this: unknown, value: number) {
          const { totalKg } = this as Partial<IBatch>;
          return value >= 0 && (totalKg === undefined || value <= totalKg);
        },
        message: "Available kg must be between 0 and total kg",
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
    operatorName: {
      type: String,
      required: [true, "Operator name is required"],
      trim: true,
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
    status: {
      type: String,
      enum: {
        values: statuses,
        message: "Status must be open, dispatched, delivered or cancelled",
      },
      default: "open",
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  { collection: "batches" },
);

batchSchema.index({ cropId: 1 });
batchSchema.index({ operatorEmail: 1 });
batchSchema.index({ status: 1, category: 1, district: 1 });
batchSchema.index({ status: 1, pricePerKg: 1 });
batchSchema.index({ status: 1, harvestDate: 1 });

export const Batch = mongoose.model<IBatch>("Batch", batchSchema);
