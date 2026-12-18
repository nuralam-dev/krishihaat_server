import { z } from "zod";

import { BANGLADESH_DISTRICTS } from "../../constants/districts.js";
import { statuses, paymentStatuses } from "./order.model.js";

export const deliveryPostcodeSchema = z
  .string({ error: "Delivery postcode is required and must be a string of exactly 4 digits" })
  .trim()
  .regex(/^\d{4}$/, "Delivery postcode must contain exactly 4 digits");

export const createOrderSchema = z.object({
  body: z.strictObject({
    batchId: z.string().regex(/^[0-9a-f]{24}$/i, "Invalid batch id"),
    quantityKg: z.number().int().positive(),
    buyerPhone: z
      .string()
      .trim()
      .regex(/^(?:\+?88)?01[3-9]\d{8}$/, "Invalid Bangladesh mobile number"),
    deliveryAddress: z
      .string()
      .trim()
      .min(1, "Delivery address is required")
      .max(500),
    deliveryDistrict: z.enum(BANGLADESH_DISTRICTS),
    deliveryPostcode: deliveryPostcodeSchema,
  }),
});

export type CreateOrderBody = z.infer<typeof createOrderSchema>["body"];

export const operatorOrdersSchema = z.object({
  query: z.strictObject({
    page: z.string().regex(/^[1-9]\d*$/, "Page must be a positive integer")
      .transform(Number)
      .pipe(z.number().int().max(Math.floor(Number.MAX_SAFE_INTEGER / 50)))
      .default(1),
    limit: z.string().regex(/^[1-9]\d*$/, "Limit must be a positive integer")
      .transform(Number)
      .pipe(z.number().int().max(50))
      .default(10),
    status: z.enum(statuses).optional(),
    paymentStatus: z.enum(paymentStatuses).optional(),
  }),
});

export type OperatorOrdersQuery = z.infer<typeof operatorOrdersSchema>["query"];

export const myOrdersSchema = z.object({
  query: operatorOrdersSchema.shape.query.pick({
    page: true,
    limit: true,
    status: true,
  }),
});

export type MyOrdersQuery = z.infer<typeof myOrdersSchema>["query"];
