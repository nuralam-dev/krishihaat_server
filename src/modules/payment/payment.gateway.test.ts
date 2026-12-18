import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const config = vi.hoisted(() => ({
  SSLCOMMERZ_STORE_ID: "sandbox-test-store",
  SSLCOMMERZ_STORE_PASSWORD: "private-test-password",
  SSLCOMMERZ_IS_SANDBOX: "true",
}));
vi.mock("../../config/env.js", () => ({ env: config }));

import { sslCommerzConfigSchema } from "./payment.config.js";
import { validatePayment } from "./payment.gateway.js";

const validation = {
  status: "VALID",
  val_id: "val-1",
  tran_id: "order-attempt-1",
  amount: "125.50",
  currency: "BDT",
  bank_tran_id: "bank-1",
  card_type: "VISA",
  risk_level: "0",
};
const fetchMock = vi.fn<typeof fetch>();

function json(value: unknown, status = 200) {
  fetchMock.mockResolvedValueOnce(
    new Response(JSON.stringify(value), { status }),
  );
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("optional SSLCommerz configuration", () => {
  it("allows a completely disabled integration and defaults to sandbox", () => {
    expect(sslCommerzConfigSchema.parse({})).toEqual({
      SSLCOMMERZ_STORE_ID: "",
      SSLCOMMERZ_STORE_PASSWORD: "",
      SSLCOMMERZ_IS_SANDBOX: "true",
    });
    expect(sslCommerzConfigSchema.safeParse(config).success).toBe(true);
  });

  it.each([
    { SSLCOMMERZ_STORE_ID: "" },
    { SSLCOMMERZ_STORE_PASSWORD: "" },
    { SSLCOMMERZ_IS_SANDBOX: "false" },
  ])("rejects incomplete or live configuration %j", (patch) => {
    expect(
      sslCommerzConfigSchema.safeParse({ ...config, ...patch }).success,
    ).toBe(false);
  });

  it("fails closed when the integration is disabled", async () => {
    const saved = config.SSLCOMMERZ_STORE_PASSWORD;
    config.SSLCOMMERZ_STORE_PASSWORD = "";
    try {
      await expect(validatePayment("val-1")).rejects.toMatchObject({
        code: "NOT_CONFIGURED",
      });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      config.SSLCOMMERZ_STORE_PASSWORD = saved;
    }
  });
});

describe("validatePayment", () => {
  it.each(["INVALID_TRANSACTION", "FAILED", "CANCELLED"])(
    "rejects provider status %s",
    async (status) => {
      json({ status });
      await expect(validatePayment("val-1")).rejects.toMatchObject({
        code: "PROVIDER_REJECTED",
      });
    },
  );
  it.each(["VALID", "VALIDATED"])(
    "validates a %s transaction and strips provider extras",
    async (status) => {
      json({
        ...validation,
        status,
        store_passwd: "do-not-return",
        card_no: "private",
      });
      expect(await validatePayment("val-1")).toEqual({
        status,
        valId: "val-1",
        tranId: "order-attempt-1",
        amount: 125.5,
        currency: "BDT",
        bankTranId: "bank-1",
        cardType: "VISA",
        riskLevel: 0,
      });
      const [target, options] = fetchMock.mock.calls[0];
      const url = new URL(String(target));
      expect(url.origin + url.pathname).toBe(
        "https://sandbox.sslcommerz.com/validator/api/validationserverAPI.php",
      );
      expect(url.searchParams.get("val_id")).toBe("val-1");
      expect(url.searchParams.get("store_passwd")).toBe(
        config.SSLCOMMERZ_STORE_PASSWORD,
      );
      expect(url.searchParams.get("format")).toBe("json");
      expect(options).toMatchObject({ method: "GET", redirect: "error" });
    },
  );

  it("preserves high risk for the caller to assess", async () => {
    json({ ...validation, risk_level: 1 });
    await expect(validatePayment("val-1")).resolves.toMatchObject({
      riskLevel: 1,
    });
  });

  it.each([
    {},
    { ...validation, val_id: "another-id" },
    { ...validation, amount: "NaN" },
    { ...validation, amount: "0" },
    { ...validation, currency: "USD" },
    { ...validation, tran_id: "" },
    { ...validation, risk_level: "unknown" },
    { ...validation, risk_level: undefined },
    { ...validation, status: "UNKNOWN" },
  ])("rejects invalid validation response %j", async (response) => {
    json(response);
    await expect(validatePayment("val-1")).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });

  it.each(["", " ", "a".repeat(51)])(
    "rejects invalid validation ID",
    async (valId) => {
      await expect(validatePayment(valId)).rejects.toMatchObject({
        code: "INVALID_INPUT",
      });
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});

describe.each([["validation", () => validatePayment("val-1")]] as const)(
  "%s transport and provider failures",
  (_, call) => {
    it("sanitizes provider rejections without logging", async () => {
      const log = vi.spyOn(console, "error");
      json({
        status: "FAILED",
        failedreason: config.SSLCOMMERZ_STORE_PASSWORD,
      });
      await expect(call()).rejects.toMatchObject({
        code: "PROVIDER_REJECTED",
        message: "Payment gateway rejected the request",
        status: 502,
      });
      expect(log).not.toHaveBeenCalled();
    });

    it("sanitizes network errors including credential-bearing URLs", async () => {
      fetchMock.mockRejectedValueOnce(
        new Error(`request ${config.SSLCOMMERZ_STORE_PASSWORD}`),
      );
      const error = await call().catch((error: unknown) => error);
      expect(error).toMatchObject({
        code: "REQUEST_FAILED",
        message: "Payment gateway request failed",
      });
      expect(error).not.toHaveProperty("cause");
      expect(String(error)).not.toContain(config.SSLCOMMERZ_STORE_PASSWORD);
      expect(JSON.stringify(error)).not.toContain(
        config.SSLCOMMERZ_STORE_PASSWORD,
      );
    });

    it("rejects HTTP errors without returning the body", async () => {
      json({ secret: config.SSLCOMMERZ_STORE_PASSWORD }, 500);
      await expect(call()).rejects.toMatchObject({ code: "REQUEST_FAILED" });
    });

    it("rejects non-JSON responses", async () => {
      fetchMock.mockResolvedValueOnce(new Response("<html>secret</html>"));
      await expect(call()).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
    });

    it("enforces a timeout and aborts even if the transport ignores the signal", async () => {
      vi.useFakeTimers();
      fetchMock.mockImplementationOnce(() => new Promise(() => {}));
      const result = expect(call()).rejects.toMatchObject({
        code: "TIMED_OUT",
        status: 504,
      });
      await vi.advanceTimersByTimeAsync(10_000);
      await result;
      expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("keeps the timeout active while reading the response body", async () => {
      vi.useFakeTimers();
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: () => new Promise(() => {}),
      } as Response);
      const result = expect(call()).rejects.toMatchObject({
        code: "TIMED_OUT",
      });
      await vi.advanceTimersByTimeAsync(10_000);
      await result;
    });
  },
);
