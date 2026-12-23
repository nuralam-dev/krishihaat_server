import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("dotenv/config", () => ({}));

beforeEach(() => {
  vi.resetModules();
  // Synthetic values only; never load .env or connect to MongoDB.
  for (const [key, value] of Object.entries({
    MONGODB_URI: "mongodb://test-user:test-password@localhost/uri_database",
    BETTER_AUTH_SECRET: "local-test-secret-with-at-least-32-characters",
    BETTER_AUTH_URL: "http://localhost:5000",
    GOOGLE_CLIENT_ID: "",
    GOOGLE_CLIENT_SECRET: "",
    SSLCOMMERZ_STORE_ID: "",
    SSLCOMMERZ_STORE_PASSWORD: "",
    SSLCOMMERZ_IS_SANDBOX: "true",
    STRIPE_SECRET_KEY: "",
    STRIPE_WEBHOOK_SECRET: "",
  }))
    vi.stubEnv(key, value);
  vi.stubEnv("MONGODB_DB_NAME", undefined);
  vi.stubEnv("STRIPE_CHECKOUT_ENABLED", undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("BETTER_AUTH_URL", () => {
  // A trailing slash survives into every string join, so
  // `${BETTER_AUTH_URL}/api/auth/...` would produce `//api/auth/...` - a path
  // Express cannot match and a callback URL Google would reject.
  it.each([
    ["https://api.example.com/", "https://api.example.com"],
    ["https://api.example.com//", "https://api.example.com"],
    ["https://api.example.com", "https://api.example.com"],
    ["https://api.example.com/api/", "https://api.example.com/api"],
  ])("normalizes %s to %s", async (configured, expected) => {
    vi.stubEnv("BETTER_AUTH_URL", configured);

    const { env } = await import("./env.js");

    expect(env.BETTER_AUTH_URL).toBe(expected);
  });
});
