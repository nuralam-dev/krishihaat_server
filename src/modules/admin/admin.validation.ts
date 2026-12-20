import { z } from "zod";

import { statuses as batchStatuses } from "../batch/batch.model.js";
import { statuses as paymentStatuses } from "../payment/payment.model.js";

// Shared table pagination: positive page, at most 50 rows per page.
const page = z
  .string()
  .regex(/^[1-9]\d*$/, "Page must be a positive integer")
  .transform(Number)
  .pipe(z.number().int().max(Math.floor(Number.MAX_SAFE_INTEGER / 50)))
  .default(1);

const limit = z
  .string()
  .regex(/^[1-9]\d*$/, "Limit must be a positive integer")
  .transform(Number)
  .pipe(z.number().int().max(50))
  .default(10);

// Strict objects: unknown query keys are rejected, not silently dropped.
export const adminStatsSchema = z.object({
  query: z.strictObject({}),
});

export const adminBatchesSchema = z.object({
  query: z.strictObject({
    page,
    limit,
    status: z.enum(batchStatuses).optional(),
  }),
});

export const adminPaymentsSchema = z.object({
  query: z.strictObject({
    page,
    limit,
    status: z.enum(paymentStatuses).optional(),
  }),
});

export type AdminStatsQuery = z.infer<typeof adminStatsSchema>["query"];
export type AdminBatchesQuery = z.infer<typeof adminBatchesSchema>["query"];
export type AdminPaymentsQuery = z.infer<typeof adminPaymentsSchema>["query"];
