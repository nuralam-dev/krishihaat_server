import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const config = vi.hoisted(() => ({
  SSLCOMMERZ_STORE_ID: "sandbox-test-store",
  SSLCOMMERZ_STORE_PASSWORD: "private-test-password",
  SSLCOMMERZ_IS_SANDBOX: "true",
  SSLCOMMERZ_CALLBACK_BASE_URL: "https://api.example.com/backend/",
}));
vi.mock("../../config/env.js", () => ({ env: config }));

import { sslCommerzConfigSchema } from "./payment.config.js";
import {
  initiatePayment,
  validatePayment,
  type InitiatePaymentPayload,
} from "./payment.gateway.js";

const payload: InitiatePaymentPayload = {
  tranId: "order-attempt-1",
  amount: 125.5,
  productName: "Mango batch",
  itemCount: 1,
  customer: {
    name: "Buyer",
    email: "buyer@example.com",
    phone: "01712345678",
    address: "House 1",
    city: "Dhaka",
    postcode: "1200",
  },
};
const initiation = {
  status: "SUCCESS",
  sessionkey: "session-1",
  GatewayPageURL: "https://sandbox.sslcommerz.com/EasyCheckOut/session-1",
};
const validation = {
  status: "VALID",
  val_id: "val-1",
  tran_id: payload.tranId,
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
      SSLCOMMERZ_CHECKOUT_ENABLED: false,
      SSLCOMMERZ_STORE_ID: "",
      SSLCOMMERZ_STORE_PASSWORD: "",
      SSLCOMMERZ_CALLBACK_BASE_URL: "",
      SSLCOMMERZ_IS_SANDBOX: "true",
    });
    expect(sslCommerzConfigSchema.safeParse(config).success).toBe(true);
  });

  it.each([
    { SSLCOMMERZ_STORE_ID: "" },
    { SSLCOMMERZ_STORE_PASSWORD: "" },
    { SSLCOMMERZ_CALLBACK_BASE_URL: "" },
    { SSLCOMMERZ_IS_SANDBOX: "false" },
  ])("rejects incomplete or live configuration %j", (patch) => {
    expect(
      sslCommerzConfigSchema.safeParse({ ...config, ...patch }).success,
    ).toBe(false);
  });

  it.each([
    "http://api.example.com",
    "https://localhost",
    "https://127.0.0.1",
    "https://10.0.0.1",
    "https://[::1]",
    "https://api.local",
    "https://user:secret@api.example.com",
    "https://api.example.com?secret=x",
    "https://api.example.com#fragment",
    "https://api.example.com:5000",
  ])("rejects nonpublic or unsafe callback base %s", (base) => {
    expect(
      sslCommerzConfigSchema.safeParse({
        ...config,
        SSLCOMMERZ_CALLBACK_BASE_URL: base,
      }).success,
    ).toBe(false);
  });

  it("fails closed when the integration is disabled", async () => {
    const saved = config.SSLCOMMERZ_STORE_PASSWORD;
    config.SSLCOMMERZ_STORE_PASSWORD = "";
    try {
      await expect(initiatePayment(payload)).rejects.toMatchObject({
        code: "NOT_CONFIGURED",
        status: 503,
      });
      await expect(validatePayment("val-1")).rejects.toMatchObject({
        code: "NOT_CONFIGURED",
      });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      config.SSLCOMMERZ_STORE_PASSWORD = saved;
    }
  });
});

describe("initiatePayment", () => {
  it("posts sandbox form data and returns only the session and trusted gateway URL", async () => {
    json({ ...initiation, store_passwd: "do-not-return", extra: "ignored" });
    expect(await initiatePayment(payload)).toEqual({
      sessionKey: "session-1",
      gatewayUrl: initiation.GatewayPageURL,
    });
    const [url, options] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(
      "https://sandbox.sslcommerz.com/gwprocess/v4/api.php",
    );
    expect(options).toMatchObject({
      method: "POST",
      redirect: "error",
      cache: "no-store",
    });
    expect(options?.body).toBeInstanceOf(URLSearchParams);
    const body = options?.body as URLSearchParams;
    expect(body.get("store_id")).toBe(config.SSLCOMMERZ_STORE_ID);
    expect(body.get("store_passwd")).toBe(config.SSLCOMMERZ_STORE_PASSWORD);
    expect(body.get("total_amount")).toBe("125.50");
    expect(body.get("currency")).toBe("BDT");
    for (const name of ["success", "fail", "cancel", "ipn"]) {
      expect(body.get(`${name}_url`)).toBe(
        `https://api.example.com/backend/api/payments/${name}`,
      );
    }
    expect(body.get("ship_add1")).toBe(payload.customer.address);
  });

  it("accepts the official sandbox gateway hostname", async () => {
    json({
      ...initiation,
      GatewayPageURL: "https://sandbox-gw.sslcommerz.com/checkout",
    });
    await expect(initiatePayment(payload)).resolves.toMatchObject({
      sessionKey: "session-1",
    });
  });

  it.each([
    "http://sandbox.sslcommerz.com/pay",
    "https://securepay.sslcommerz.com/pay",
    "https://sandbox.sslcommerz.com.evil.com/pay",
    "https://evil.com/pay",
    "https://user:secret@sandbox.sslcommerz.com/pay",
    "https://sandbox.sslcommerz.com:8443/pay",
    "/checkout",
    "javascript:alert(1)",
  ])("rejects untrusted gateway URL %s", async (url) => {
    json({ ...initiation, GatewayPageURL: url });
    await expect(initiatePayment(payload)).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });

  it.each([
    null,
    {},
    { ...initiation, sessionkey: "" },
    { ...initiation, status: "UNKNOWN" },
  ])("rejects malformed initiation response %j", async (response) => {
    json(response);
    await expect(initiatePayment(payload)).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });

  it.each([0, -1, 0.001, 1e-12, 9.99, 500_000.01, 10.123, Infinity, NaN])(
    "rejects invalid amount %s without fetching",
    async (amount) => {
      await expect(
        initiatePayment({ ...payload, amount }),
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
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
        tranId: payload.tranId,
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

describe.each([
  ["initiation", () => initiatePayment(payload)],
  ["validation", () => validatePayment("val-1")],
] as const)("%s transport and provider failures", (_, call) => {
  it("sanitizes provider rejections without logging", async () => {
    const log = vi.spyOn(console, "error");
    json({ status: "FAILED", failedreason: config.SSLCOMMERZ_STORE_PASSWORD });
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
    const result = expect(call()).rejects.toMatchObject({ code: "TIMED_OUT" });
    await vi.advanceTimersByTimeAsync(10_000);
    await result;
  });
});
