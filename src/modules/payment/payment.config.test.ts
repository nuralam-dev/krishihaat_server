import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("dotenv/config", () => ({}));
import { sslCommerzConfigSchema } from "./payment.config.js";

const sandbox = {
  SSLCOMMERZ_STORE_ID: "test-store",
  SSLCOMMERZ_STORE_PASSWORD: "test-password",
  SSLCOMMERZ_IS_SANDBOX: "true",
};
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("legacy verification configuration", () => {
  it("is optional and ignores retired initiation settings", () => {
    expect(
      sslCommerzConfigSchema.parse({
        SSLCOMMERZ_CHECKOUT_ENABLED: "true",
        SSLCOMMERZ_CALLBACK_BASE_URL: "unused",
      }),
    ).toEqual({
      SSLCOMMERZ_STORE_ID: "",
      SSLCOMMERZ_STORE_PASSWORD: "",
      SSLCOMMERZ_IS_SANDBOX: "true",
    });
    expect(sslCommerzConfigSchema.parse(sandbox)).toEqual(sandbox);
  });
  it.each(["SSLCOMMERZ_STORE_ID", "SSLCOMMERZ_STORE_PASSWORD"])(
    "requires paired credentials when %s is absent",
    (key) => {
      expect(
        sslCommerzConfigSchema.safeParse({ ...sandbox, [key]: "" }).success,
      ).toBe(false);
    },
  );
  it("still rejects live verification", () => {
    expect(
      sslCommerzConfigSchema.safeParse({
        ...sandbox,
        SSLCOMMERZ_IS_SANDBOX: "false",
      }).success,
    ).toBe(false);
  });
});

describe("Stripe environment isolation", () => {
  function configure() {
    vi.resetModules();
    for (const [key, value] of Object.entries({
      MONGODB_URI: "mongodb://localhost/test",
      BETTER_AUTH_SECRET: "local-test-secret-with-at-least-32-characters",
      BETTER_AUTH_URL: "http://localhost:5000",
      GOOGLE_CLIENT_ID: "",
      GOOGLE_CLIENT_SECRET: "",
      SSLCOMMERZ_STORE_ID: "",
      SSLCOMMERZ_STORE_PASSWORD: "",
      SSLCOMMERZ_IS_SANDBOX: "true",
      SSLCOMMERZ_CHECKOUT_ENABLED: "true",
    }))
      vi.stubEnv(key, value);
  }
  it("allows Stripe with no SSLCommerz credentials despite a stale enable flag", async () => {
    configure();
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_local");
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_local");
    vi.stubEnv("STRIPE_CHECKOUT_ENABLED", "true");
    const { env } = await import("../../config/env.js");
    expect(env.STRIPE_CHECKOUT_ENABLED).toBe(true);
    expect(env.SSLCOMMERZ_STORE_ID).toBe("");
    expect(env.SSLCOMMERZ_STORE_PASSWORD).toBe("");
  });
  it("keeps Stripe disabled by default without credentials", async () => {
    configure();
    for (const key of [
      "STRIPE_SECRET_KEY",
      "STRIPE_WEBHOOK_SECRET",
      "STRIPE_CHECKOUT_ENABLED",
    ])
      vi.stubEnv(key, undefined);
    const { env } = await import("../../config/env.js");
    expect(env.STRIPE_CHECKOUT_ENABLED).toBe(false);
  });
});
