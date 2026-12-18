import { describe, expect, it } from "vitest";

import { sslCommerzConfigSchema } from "./payment.config.js";

const sandbox = {
  SSLCOMMERZ_STORE_ID: "test-store",
  SSLCOMMERZ_STORE_PASSWORD: "test-password",
  SSLCOMMERZ_IS_SANDBOX: "true",
  SSLCOMMERZ_CALLBACK_BASE_URL: "https://api.example.com",
};

describe("configurable sandbox checkout", () => {
  it("defaults off with no credentials so other APIs remain available", () => {
    expect(sslCommerzConfigSchema.parse({}).SSLCOMMERZ_CHECKOUT_ENABLED).toBe(
      false,
    );
    expect(
      sslCommerzConfigSchema.parse(sandbox).SSLCOMMERZ_CHECKOUT_ENABLED,
    ).toBe(false);
  });

  it.each([true, "true"])(
    "enables only explicit true %j with valid sandbox configuration",
    (enabled) => {
      expect(
        sslCommerzConfigSchema.parse({
          ...sandbox,
          SSLCOMMERZ_CHECKOUT_ENABLED: enabled,
        }).SSLCOMMERZ_CHECKOUT_ENABLED,
      ).toBe(true);
    },
  );

  it.each([false, "false", undefined])(
    "keeps checkout disabled for %j",
    (enabled) => {
      expect(
        sslCommerzConfigSchema.parse({
          ...sandbox,
          SSLCOMMERZ_CHECKOUT_ENABLED: enabled,
        }).SSLCOMMERZ_CHECKOUT_ENABLED,
      ).toBe(false);
    },
  );

  it.each(["", "TRUE", "False", "1", "0", "yes", 1, 0, null])(
    "rejects ambiguous enable flag %j",
    (enabled) => {
      expect(
        sslCommerzConfigSchema.safeParse({
          ...sandbox,
          SSLCOMMERZ_CHECKOUT_ENABLED: enabled,
        }).success,
      ).toBe(false);
    },
  );

  it("rejects enabling without any sandbox credentials", () => {
    const result = sslCommerzConfigSchema.safeParse({
      SSLCOMMERZ_CHECKOUT_ENABLED: "true",
    });
    expect(result.success).toBe(false);
    if (!result.success)
      expect(result.error.issues.map((issue) => issue.path[0]).sort()).toEqual([
        "SSLCOMMERZ_CALLBACK_BASE_URL",
        "SSLCOMMERZ_STORE_ID",
        "SSLCOMMERZ_STORE_PASSWORD",
      ]);
  });

  it.each([
    "SSLCOMMERZ_STORE_ID",
    "SSLCOMMERZ_STORE_PASSWORD",
    "SSLCOMMERZ_CALLBACK_BASE_URL",
  ] as const)("rejects enabled checkout missing %s", (key) => {
    expect(
      sslCommerzConfigSchema.safeParse({
        ...sandbox,
        [key]: " ",
        SSLCOMMERZ_CHECKOUT_ENABLED: "true",
      }).success,
    ).toBe(false);
  });

  it.each([
    "http://api.example.com",
    "https://localhost",
    "https://127.0.0.1",
    "https://user:secret@api.example.com",
    "https://api.example.com?token=secret",
  ])("rejects unsafe enabled callback base %s", (base) => {
    expect(
      sslCommerzConfigSchema.safeParse({
        ...sandbox,
        SSLCOMMERZ_CALLBACK_BASE_URL: base,
        SSLCOMMERZ_CHECKOUT_ENABLED: "true",
      }).success,
    ).toBe(false);
  });

  it.each([true, false, "true", "false"])(
    "rejects live mode regardless of checkout flag %j",
    (enabled) => {
      expect(
        sslCommerzConfigSchema.safeParse({
          ...sandbox,
          SSLCOMMERZ_IS_SANDBOX: "false",
          SSLCOMMERZ_CHECKOUT_ENABLED: enabled,
        }).success,
      ).toBe(false);
    },
  );
});
