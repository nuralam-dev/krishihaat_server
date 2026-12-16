import "dotenv/config";

import { z } from "zod";

// Validate only the variables needed right now. Future API credentials
// (BetterAuth, SSLCommerz, Gemini, ImgBB) are intentionally not required.
const envSchema = z.object({
  PORT: z.coerce.number().int().default(5000),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  CLIENT_URL: z.url().default("http://localhost:3000"),
  MONGODB_URI: z
    .string()
    .min(1, "MONGODB_URI is required")
    .refine(
      (value) =>
        value.startsWith("mongodb://") || value.startsWith("mongodb+srv://"),
      "MONGODB_URI must start with mongodb:// or mongodb+srv://",
    ),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  // Report variable names and messages only - never echo raw values,
  // MONGODB_URI can contain credentials.
  const details = parsed.error.issues
    .map((issue) => `  - ${issue.path.join(".")}: ${issue.message}`)
    .join("\n");
  console.error(`Environment validation failed:\n${details}`);
  process.exit(1);
}

export const env = parsed.data;
