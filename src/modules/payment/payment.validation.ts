import { z } from "zod";

import { statuses } from "./payment.model.js";

const paymentsHistorySchema = z.object({
  query: z.strictObject({
    page: z
      .string()
      .regex(/^[1-9]\d*$/, "Page must be a positive integer")
      .transform(Number)
      .pipe(
        z
          .number()
          .int()
          .max(Math.floor(Number.MAX_SAFE_INTEGER / 50)),
      )
      .default(1),
    limit: z
      .string()
      .regex(/^[1-9]\d*$/, "Limit must be a positive integer")
      .transform(Number)
      .pipe(z.number().int().max(50))
      .default(10),
    status: z.enum(statuses).optional(),
  }),
});

export const operatorPaymentsSchema = paymentsHistorySchema;
export const myPaymentsSchema = paymentsHistorySchema;
export type MyPaymentsQuery = z.infer<typeof myPaymentsSchema>["query"];

export type OperatorPaymentsQuery = z.infer<
  typeof operatorPaymentsSchema
>["query"];

export const paymentResultSchema = z.object({
  params: z.strictObject({
    orderId: z.string().regex(/^[a-f0-9]{24}$/i, "Invalid order id"),
  }),
});
export type PaymentResultParams = z.infer<typeof paymentResultSchema>["params"];
