import { z } from "zod";

export const paymentInitSchema = z.object({
  body: z.strictObject({
    orderId: z.string().regex(/^[0-9a-f]{24}$/i, "Invalid order id"),
  }),
});

export type PaymentInitBody = z.infer<typeof paymentInitSchema>["body"];
