import { z } from "zod";

import { BANGLADESH_DISTRICTS } from "../../constants/districts.js";

const userId = z.string().regex(/^[0-9a-f]{24}$/, "Invalid user id");

// Strict object: email, password, role and isVerified are not self-editable,
// so any other key is rejected instead of silently dropped.
export const updateMeSchema = z.object({
  body: z
    .strictObject({
      name: z.string().trim().min(1, "Name is required").max(120),
      image: z.string().trim().min(1, "Image is required").max(500),
      phone: z.string().trim().max(20),
      district: z.enum(BANGLADESH_DISTRICTS),
      address: z.string().trim().max(300),
      farmName: z.string().trim().min(1, "Farm name is required").max(120),
    })
    .partial()
    .refine((value) => Object.keys(value).length > 0, {
      message: "At least one field is required",
    }),
});

export const verificationSchema = z.object({
  params: z.object({ id: userId }),
  body: z.strictObject({ isVerified: z.boolean() }),
});

export type UpdateMeBody = z.infer<typeof updateMeSchema>["body"];
export type VerificationParams = z.infer<typeof verificationSchema>["params"];
export type VerificationBody = z.infer<typeof verificationSchema>["body"];
