import { z } from "zod";

import { BANGLADESH_DISTRICTS } from "../../constants/districts.js";

const dhakaDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka" });

// Future means a calendar day after today in Asia/Dhaka.
function isFutureHarvestDate(date: Date): boolean {
  return dhakaDay.format(date) > dhakaDay.format(new Date());
}

const batchId = z.string().regex(/^[0-9a-f]{24}$/i, "Invalid batch id");

// Strict object: ownership, status and stock fields are derived by the
// server, so any client-supplied value for them is rejected.
const batchFields = z.strictObject({
  cropId: z.string().regex(/^[0-9a-f]{24}$/, "Invalid crop id"),
  title: z.string().trim().min(1, "Title is required").max(160),
  description: z.string().trim().min(1, "Description is required").max(2000),
  image: z.string().trim().min(1, "Image is required").max(500),
  district: z.enum(BANGLADESH_DISTRICTS),
  harvestDate: z.coerce.date().refine(isFutureHarvestDate, {
    message: "Harvest date must be a future date in Asia/Dhaka",
  }),
  totalKg: z.number().int().positive("Total kg must be a positive integer"),
  pricePerKg: z.number().positive("Price per kg must be greater than 0"),
  minOrderKg: z
    .number()
    .int()
    .positive("Minimum order kg must be a positive integer"),
  deliveryCharge: z.number().min(0, "Delivery charge cannot be negative"),
});

export const createBatchSchema = z.object({
  body: batchFields.refine((value) => value.minOrderKg <= value.totalKg, {
    message: "Minimum order kg cannot exceed total kg",
    path: ["minOrderKg"],
  }),
});

// The same rules as creation, applied only to the fields that are present.
export const updateBatchSchema = z.object({
  params: z.object({ id: batchId }),
  body: batchFields
    .partial()
    .refine((value) => Object.keys(value).length > 0, {
      message: "At least one field is required",
    })
    .refine(
      (value) =>
        value.minOrderKg === undefined ||
        value.totalKg === undefined ||
        value.minOrderKg <= value.totalKg,
      {
        message: "Minimum order kg cannot exceed total kg",
        path: ["minOrderKg"],
      },
    ),
});

export const idParamsSchema = z.object({
  params: z.object({ id: batchId }),
});

export const updateStatusSchema = z.object({
  params: z.object({ id: batchId }),
  body: z.strictObject({
    status: z.enum(["dispatched", "delivered", "cancelled"]),
  }),
});

export type CreateBatchBody = z.infer<typeof createBatchSchema>["body"];
export type UpdateBatchBody = z.infer<typeof updateBatchSchema>["body"];
export type UpdateBatchParams = z.infer<typeof updateBatchSchema>["params"];
export type IdParams = z.infer<typeof idParamsSchema>["params"];
export type UpdateStatusBody = z.infer<typeof updateStatusSchema>["body"];

export const listBatchesSchema = z.object({
  query: z.strictObject({
    page: z
      .string()
      .regex(/^[1-9]\d*$/, "Page must be a positive integer")
      .transform(Number)
      .pipe(
        z
          .number()
          .int()
          .max(Math.floor(Number.MAX_SAFE_INTEGER / 9)),
      )
      .default(1),
    search: z.string().trim().max(160).optional(),
    category: z
      .enum([
        "Fruit",
        "Vegetable",
        "Rice & Grain",
        "Fish",
        "Honey & Dairy",
        "Spice",
      ])
      .optional(),
    district: z.enum(BANGLADESH_DISTRICTS).optional(),
    sort: z.enum(["price-asc", "price-desc", "harvest-asc"]).optional(),
  }),
});

export const latestBatchesSchema = z.object({ query: z.strictObject({}) });
export const myBatchesSchema = z.object({
  query: z.strictObject({
    page: z.string().regex(/^[1-9]\d*$/, "Page must be a positive integer").transform(Number)
      .pipe(z.number().int().max(Math.floor(Number.MAX_SAFE_INTEGER / 50))).default(1),
    limit: z.string().regex(/^[1-9]\d*$/, "Limit must be a positive integer").transform(Number)
      .pipe(z.number().int().max(50)).default(9),
  }),
});
export const batchDetailSchema = idParamsSchema.extend({
  query: z.strictObject({}),
});
export type ListBatchesQuery = z.infer<typeof listBatchesSchema>["query"];
export type MyBatchesQuery = z.infer<typeof myBatchesSchema>["query"];

export const batchOrdersSchema = idParamsSchema.extend({
  query: myBatchesSchema.shape.query.extend({ limit: myBatchesSchema.shape.query.shape.limit.default(10) }),
});
export type BatchOrdersQuery = z.infer<typeof batchOrdersSchema>["query"];
