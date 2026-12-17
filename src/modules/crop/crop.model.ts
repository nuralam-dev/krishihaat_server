import mongoose from "mongoose";

import type { CropCategory, ICrop } from "./crop.interface.js";

const categories: CropCategory[] = [
  "Fruit",
  "Vegetable",
  "Rice & Grain",
  "Fish",
  "Honey & Dairy",
  "Spice",
];

const cropSchema = new mongoose.Schema<ICrop>(
  {
    name: {
      type: String,
      required: [true, "Name is required"],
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
    image: {
      type: String,
      required: [true, "Image is required"],
    },
    season: {
      type: String,
      required: [true, "Season is required"],
    },
    description: {
      type: String,
      required: [true, "Description is required"],
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  { collection: "crops" },
);

// "Potato" and "potato" are the same crop, so the unique index ignores case.
cropSchema.index(
  { name: 1 },
  { unique: true, collation: { locale: "en", strength: 2 } },
);
cropSchema.index({ category: 1, isActive: 1 });

export const Crop = mongoose.model<ICrop>("Crop", cropSchema);
