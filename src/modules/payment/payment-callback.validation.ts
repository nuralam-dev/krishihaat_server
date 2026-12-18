import { z } from "zod";

const identifier = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]+$/);
export const paymentCallbackSchema = z.object({
  tran_id: identifier.min(1).max(30),
  val_id: z.preprocess(
    (value) => (value === "" ? undefined : value),
    identifier.min(1).max(50).optional(),
  ),
  status: z
    .enum(["VALID", "VALIDATED", "FAILED", "CANCELLED", "PENDING"])
    .optional(),
});
// Other gateway form fields are discarded, including amount and redirect URLs.
export type PaymentCallbackBody = z.infer<typeof paymentCallbackSchema>;
