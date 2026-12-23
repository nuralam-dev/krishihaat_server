import "dotenv/config";

import { z } from "zod";

import { sslCommerzConfigSchema } from "../modules/payment/payment.config.js";

const stripeConfigSchema = z
  .object({
    STRIPE_SECRET_KEY: z
      .string()
      .trim()
      .default("")
      .refine(
        (value) => value === "" || /^sk_test_[a-zA-Z0-9]+$/.test(value),
        "STRIPE_SECRET_KEY must be a test-mode sk_test_ key",
      ),
    STRIPE_WEBHOOK_SECRET: z.string().trim().default(""),
    STRIPE_CHECKOUT_ENABLED: z
      .union([
        z.boolean(),
        z.enum(["true", "false"]).transform((value) => value === "true"),
      ])
      .default(false),
  })
  .superRefine((data, ctx) => {
    if (data.STRIPE_CHECKOUT_ENABLED) {
      for (const key of [
        "STRIPE_SECRET_KEY",
        "STRIPE_WEBHOOK_SECRET",
      ] as const) {
        if (!data[key]) {
          ctx.addIssue({
            code: "custom",
            path: [key],
            message:
              "Stripe secret key and webhook secret are required when checkout is enabled",
          });
        }
      }
    }
  });

// Integrations may be omitted; supplied configuration must be valid.
const envSchema = z
  .object({
    PORT: z.coerce.number().int().default(5001),
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    CLIENT_URL: z.url().default("http://localhost:3000"),
    MONGODB_DB_NAME: z.string().trim().min(1).default("krishihaat"),
    MONGODB_URI: z
      .string()
      .min(1, "MONGODB_URI is required")
      .refine(
        (value) =>
          value.startsWith("mongodb://") || value.startsWith("mongodb+srv://"),
        "MONGODB_URI must start with mongodb:// or mongodb+srv://",
      ),
    BETTER_AUTH_SECRET: z
      .string()
      .min(32, "BETTER_AUTH_SECRET must be at least 32 characters"),
    BETTER_AUTH_URL: z
      .url("BETTER_AUTH_URL must be a valid URL")
      // A trailing slash survives into every string join, so a naive
      // `${BETTER_AUTH_URL}/api/auth/...` produces `//api/auth/...` - a path
      // Express cannot match, and a callback URL Google would reject. Strip
      // it once here so every consumer (BetterAuth's `baseURL` included)
      // works from the same normalized value.
      .transform((value) => value.replace(/\/+$/, "")),
    // Google OAuth is optional, but the pair must always be provided together.
    GOOGLE_CLIENT_ID: z.string().default(""),
    GOOGLE_CLIENT_SECRET: z.string().default(""),
    IMGBB_API_KEY: z.string().trim().optional(),
    GEMINI_API_KEY: z.string().trim().optional(),
    GEMINI_MODEL: z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9._/-]*$/)
      .optional(),
  })
  .refine(
    (data) =>
      Boolean(data.GOOGLE_CLIENT_ID) === Boolean(data.GOOGLE_CLIENT_SECRET),
    {
      message:
        "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be provided together",
      path: ["GOOGLE_CLIENT_ID"],
    },
  )
  .and(sslCommerzConfigSchema)
  .and(stripeConfigSchema);

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  // Report variable names and messages only - never echo raw values,
  // MONGODB_URI and BETTER_AUTH_SECRET can contain credentials.
  const details = parsed.error.issues
    .map((issue) => `  - ${issue.path.join(".") || "(root)"}: ${issue.message}`)
    .join("\n");
  console.error(`Environment validation failed:\n${details}`);
  process.exit(1);
}

export const env = parsed.data;
