import { z } from "zod";

function isPublicHttpsBase(value: string): boolean {
  try {
    const url = new URL(value);
    // Require a public DNS name, not loopback, private IPs or local-only names.
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.search &&
      !url.hash &&
      /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(url.hostname) &&
      !/(?:^|\.)(?:localhost|local|internal|test|invalid)$/i.test(url.hostname)
    );
  } catch {
    return false;
  }
}

export const sslCommerzConfigSchema = z
  .object({
    SSLCOMMERZ_CHECKOUT_ENABLED: z
      .union([
        z.boolean(),
        z.enum(["true", "false"]).transform((value) => value === "true"),
      ])
      .default(false),
    SSLCOMMERZ_STORE_ID: z.string().trim().default(""),
    SSLCOMMERZ_STORE_PASSWORD: z.string().trim().default(""),
    SSLCOMMERZ_IS_SANDBOX: z.literal("true").default("true"),
    SSLCOMMERZ_CALLBACK_BASE_URL: z
      .string()
      .trim()
      .default("")
      .refine(
        (value) => value === "" || isPublicHttpsBase(value),
        "SSLCOMMERZ_CALLBACK_BASE_URL must be a public HTTPS base URL without credentials, query or fragment",
      ),
  })
  .superRefine((data, ctx) => {
    const keys = [
      "SSLCOMMERZ_STORE_ID",
      "SSLCOMMERZ_STORE_PASSWORD",
      "SSLCOMMERZ_CALLBACK_BASE_URL",
    ] as const;
    if (data.SSLCOMMERZ_CHECKOUT_ENABLED || keys.some((key) => data[key])) {
      for (const key of keys) {
        if (!data[key])
          ctx.addIssue({
            code: "custom",
            path: [key],
            message:
              "SSLCommerz store ID, password and callback base URL must be provided together",
          });
      }
    }
  });
