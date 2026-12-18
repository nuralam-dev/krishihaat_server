import { z } from "zod";

// Optional credentials exist only to verify unresolved legacy payments.
// Old initiation flags and callback URL settings are intentionally ignored.
export const sslCommerzConfigSchema = z
  .object({
    SSLCOMMERZ_STORE_ID: z.string().trim().default(""),
    SSLCOMMERZ_STORE_PASSWORD: z.string().trim().default(""),
    SSLCOMMERZ_IS_SANDBOX: z.literal("true").default("true"),
  })
  .superRefine((data, ctx) => {
    const keys = ["SSLCOMMERZ_STORE_ID", "SSLCOMMERZ_STORE_PASSWORD"] as const;
    if (keys.some((key) => data[key])) {
      for (const key of keys) {
        if (!data[key])
          ctx.addIssue({
            code: "custom",
            path: [key],
            message:
              "Legacy SSLCommerz store ID and password must be provided together",
          });
      }
    }
  });
