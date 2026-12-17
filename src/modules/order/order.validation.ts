import { z } from "zod";

import { BANGLADESH_DISTRICTS } from "../../constants/districts.js";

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
  }),
});

export type CreateOrderBody = z.infer<typeof createOrderSchema>["body"];
