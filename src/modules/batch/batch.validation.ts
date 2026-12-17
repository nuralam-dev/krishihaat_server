import { z } from "zod";

import { BANGLADESH_DISTRICTS } from "../../constants/districts.js";

const dhakaDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka" });

// Future means a calendar day after today in Asia/Dhaka.
function isFutureHarvestDate(date: Date): boolean {
  return dhakaDay.format(date) > dhakaDay.format(new Date());
}

// Strict object: ownership, status and stock fields are derived by the
// server, so any client-supplied value for them is rejected.
export const createBatchSchema = z.object({
  body: z
    .strictObject({
      cropId: z.string().regex(/^[0-9a-f]{24}$/, "Invalid crop id"),
      title: z.string().trim().min(1, "Title is required").max(160),
      description: z
        .string()
        .trim()
        .min(1, "Description is required")
        .max(2000),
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
    })
    .refine((value) => value.minOrderKg <= value.totalKg, {
      message: "Minimum order kg cannot exceed total kg",
      path: ["minOrderKg"],
    }),
});

export type CreateBatchBody = z.infer<typeof createBatchSchema>["body"];
