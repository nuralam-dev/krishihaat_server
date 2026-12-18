import type { Request, RequestHandler, Response } from "express";
import mongoose from "mongoose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const flags = vi.hoisted(() => ({
  SSLCOMMERZ_CHECKOUT_ENABLED: true as boolean | string | undefined,
  SSLCOMMERZ_STORE_ID: "test-store",
  SSLCOMMERZ_STORE_PASSWORD: "test-password",
  SSLCOMMERZ_IS_SANDBOX: "true",
  SSLCOMMERZ_CALLBACK_BASE_URL: "https://api.example.com",
}));
vi.mock("../../config/env.js", () => ({ env: flags }));
vi.mock("./payment.gateway.js", async (original) => ({
  ...(await original<typeof import("./payment.gateway.js")>()),
  initiatePayment: vi.fn(),
  assertPaymentGatewayConfigured: vi.fn(),
}));
vi.mock("../../middlewares/requireAuth.js", () => ({
  requireAuth: ((req, res, next) => {
    const role = req.headers.authorization;
    if (!role) {
      res.status(401).json({ success: false });
      return;
    }
    req.user = {
      id: "buyer-id",
      email: role === "missing-email" ? "" : "buyer@example.com",
      role: role === "admin" || role === "operator" ? role : "user",
      isVerified: true,
    };
    next();
  }) satisfies RequestHandler,
}));

import { Batch } from "../batch/batch.model.js";
import { Order } from "../order/order.model.js";
import { Payment } from "./payment.model.js";
import { CheckoutAttempt } from "./checkout-attempt.model.js";
import type { ICheckoutAttempt } from "./checkout-attempt.model.js";
import {
  initiatePayment,
  assertPaymentGatewayConfigured,
  PaymentGatewayError,
} from "./payment.gateway.js";
import { initOrderPayment } from "./payment-init.service.js";
import paymentRouter from "./payment.route.js";
import { sslCommerzConfigSchema } from "./payment.config.js";

const orderId = "507f1f77bcf86cd799439011";
const buyerEmail = "buyer@example.com";
const gatewayUrl = "https://sandbox.sslcommerz.com/EasyCheckOut/session-1";
const records = new Map<string, ICheckoutAttempt>();
let order: Record<string, unknown> | null;
let batch: Record<string, unknown> | null;

// Invoke the Express router without HTTP sockets or external infrastructure.
async function post(body: unknown = { orderId }, role?: string) {
  return new Promise<{ status: number; body: unknown }>((resolve, reject) => {
    let responseStatus = 200;
    const req = {
      method: "POST",
      url: "/init",
      headers: { authorization: role },
      body,
      params: {},
      query: {},
    } as Request;
    const res = {
      locals: {},
      status(status: number) {
        responseStatus = status;
        return this;
      },
      json(value: unknown) {
        resolve({ status: responseStatus, body: value });
        return this;
      },
    } as unknown as Response;
    paymentRouter(req, res, (error?: unknown) => {
      if (error instanceof Error && "status" in error) {
        resolve({
          status: Number(error.status),
          body: { success: false, message: error.message },
        });
      } else reject(error ?? new Error("Route did not handle request"));
    });
  });
}

beforeEach(() => {
  Object.assign(flags, {
    SSLCOMMERZ_CHECKOUT_ENABLED: true,
    SSLCOMMERZ_STORE_ID: "test-store",
    SSLCOMMERZ_STORE_PASSWORD: "test-password",
    SSLCOMMERZ_IS_SANDBOX: "true",
    SSLCOMMERZ_CALLBACK_BASE_URL: "https://api.example.com",
  });
  records.clear();
  order = {
    _id: new mongoose.Types.ObjectId(orderId),
    batchId: new mongoose.Types.ObjectId(),
    buyerEmail,
    buyerName: "Stored Buyer",
    buyerPhone: "01712345678",
    deliveryAddress: "House 1",
    deliveryDistrict: "Dhaka",
    deliveryPostcode: "1200",
    quantityKg: 5,
    totalAmount: 125.5,
    pricePerKg: 999,
    batchTitle: "Stored Mango",
    status: "pending",
    paymentStatus: "unpaid",
  };
  batch = {
    status: "open",
    harvestDate: new Date(Date.now() + 86_400_000),
    availableKg: 10,
  };
  vi.mocked(initiatePayment).mockResolvedValue({
    sessionKey: "session-1",
    gatewayUrl,
  });
  vi.mocked(assertPaymentGatewayConfigured).mockReset();
  vi.spyOn(Order, "findOne").mockImplementation(((filter: {
    buyerEmail: string;
  }) => ({
    lean: async () => (filter.buyerEmail === order?.buyerEmail ? order : null),
  })) as never);
  vi.spyOn(Batch, "findById").mockImplementation((() => ({
    lean: async () => batch,
  })) as never);
  vi.spyOn(CheckoutAttempt, "findOneAndUpdate").mockImplementation((async (
    filter: { _id: mongoose.Types.ObjectId; state: string; buyerEmail: string },
    update: { $set: Partial<ICheckoutAttempt> },
  ) => {
    const existing = records.get(String(filter._id));
    if (
      existing?.state !== filter.state ||
      existing.buyerEmail !== filter.buyerEmail
    )
      return null;
    const next = { ...existing, ...update.$set };
    delete next.sessionKey;
    delete next.gatewayUrl;
    delete next.reusableUntil;
    records.set(String(filter._id), next);
    return next;
  }) as never);
  vi.spyOn(CheckoutAttempt, "create").mockImplementation((async (
    value: ICheckoutAttempt,
  ) => {
    const key = String(value._id);
    if (records.has(key))
      throw Object.assign(new Error("duplicate"), { code: 11000 });
    records.set(key, { ...value });
    return value;
  }) as never);
  vi.spyOn(CheckoutAttempt, "findById").mockImplementation(((
    id: mongoose.Types.ObjectId,
  ) => ({
    select() {
      return this;
    },
    lean: async () => records.get(String(id)) ?? null,
  })) as never);
  vi.spyOn(CheckoutAttempt, "updateOne").mockImplementation((async (
    filter: { _id: mongoose.Types.ObjectId; tranId: string; state: string },
    update: { $set: Partial<ICheckoutAttempt> },
  ) => {
    const existing = records.get(String(filter._id));
    if (
      !existing ||
      existing.tranId !== filter.tranId ||
      existing.state !== filter.state
    ) {
      return { matchedCount: 0 };
    }
    Object.assign(existing, update.$set);
    return { matchedCount: 1 };
  }) as never);
  // These are forbidden initiation side effects, including terminal history.
  for (const model of [Order, Batch, Payment]) {
    vi.spyOn(model, "updateOne").mockImplementation(() => {
      throw new Error("Forbidden mutation");
    });
    vi.spyOn(model, "create").mockImplementation(() => {
      throw new Error("Forbidden mutation");
    });
  }
});

afterEach(() => {
  for (const model of [Order, Batch, Payment]) {
    expect(model.updateOne).not.toHaveBeenCalled();
    expect(model.create).not.toHaveBeenCalled();
  }
  vi.restoreAllMocks();
  vi.mocked(initiatePayment).mockReset();
});

describe("POST /api/payments/init", () => {
  it("defaults checkout to disabled", () => {
    expect(sslCommerzConfigSchema.parse({}).SSLCOMMERZ_CHECKOUT_ENABLED).toBe(
      false,
    );
  });
  it("requires authentication and the buyer role", async () => {
    expect((await post()).status).toBe(401);
    for (const role of ["operator", "admin"])
      expect((await post({ orderId }, role)).status).toBe(403);
    expect((await post({ orderId }, "missing-email")).status).toBe(401);
    expect(Order.findOne).not.toHaveBeenCalled();
  });

  it.each([
    {},
    { orderId: "invalid" },
    { orderId: 123 },
    { orderId, amount: 10 },
    { orderId, buyerEmail },
  ])("rejects invalid or client-controlled request %j", async (body) => {
    expect((await post(body, "user")).status).toBe(400);
    expect(Order.findOne).not.toHaveBeenCalled();
  });

  it.each([true, "true"])(
    "returns the successful public contract with explicit enable flag %s",
    async (enabled) => {
      flags.SSLCOMMERZ_CHECKOUT_ENABLED = enabled;
      const response = await post({ orderId }, "user");
      expect(response).toEqual({
        status: 201,
        body: {
          success: true,
          data: {
            orderId,
            tranId: expect.stringMatching(/^[a-f0-9]{28}$/),
            gatewayUrl,
          },
        },
      });
    },
  );

  it.each([false, "false", undefined])(
    "disables checkout for flag %s without DB or gateway calls",
    async (enabled) => {
      flags.SSLCOMMERZ_CHECKOUT_ENABLED = enabled;
      expect(await post({ orderId }, "user")).toMatchObject({
        status: 503,
        body: {
          success: false,
          message: "Sandbox checkout is disabled or not configured",
        },
      });
      expect(Order.findOne).not.toHaveBeenCalled();
      expect(CheckoutAttempt.create).not.toHaveBeenCalled();
      expect(initiatePayment).not.toHaveBeenCalled();
    },
  );

  it.each([
    { SSLCOMMERZ_STORE_ID: "" },
    { SSLCOMMERZ_STORE_PASSWORD: "" },
    { SSLCOMMERZ_CALLBACK_BASE_URL: "" },
    { SSLCOMMERZ_CALLBACK_BASE_URL: "http://localhost:5000" },
    { SSLCOMMERZ_IS_SANDBOX: "false" },
    { SSLCOMMERZ_CHECKOUT_ENABLED: "yes" },
  ])(
    "rejects incomplete or invalid enabled configuration before side effects %j",
    async (patch) => {
      Object.assign(flags, patch);
      expect((await post({ orderId }, "user")).status).toBe(503);
      expect(Order.findOne).not.toHaveBeenCalled();
      expect(CheckoutAttempt.create).not.toHaveBeenCalled();
      expect(initiatePayment).not.toHaveBeenCalled();
    },
  );
});

describe("order checkout validation", () => {
  it("filters the database lookup by authenticated buyer email", async () => {
    await expect(
      initOrderPayment("another@example.com", orderId),
    ).rejects.toMatchObject({ status: 404 });
    expect(Order.findOne).toHaveBeenCalledWith({
      _id: orderId,
      buyerEmail: "another@example.com",
    });
    expect(initiatePayment).not.toHaveBeenCalled();
  });

  it("rejects nonexistent orders", async () => {
    order = null;
    await expect(initOrderPayment(buyerEmail, orderId)).rejects.toMatchObject({
      status: 404,
    });
  });

  it.each([
    { status: "confirmed" },
    { status: "cancelled" },
    { paymentStatus: "paid" },
    { paymentStatus: "refund_pending" },
  ])("requires pending/unpaid %j", async (patch) => {
    Object.assign(order!, patch);
    await expect(initOrderPayment(buyerEmail, orderId)).rejects.toMatchObject({
      status: 409,
    });
    expect(initiatePayment).not.toHaveBeenCalled();
  });

  it.each([0, 9.99, 500000.01, 125.555, Infinity, NaN])(
    "rejects unsupported stored BDT amount %s",
    async (totalAmount) => {
      order!.totalAmount = totalAmount;
      await expect(initOrderPayment(buyerEmail, orderId)).rejects.toMatchObject(
        { status: 400 },
      );
      expect(CheckoutAttempt.create).not.toHaveBeenCalled();
    },
  );

  it.each([
    null,
    { status: "cancelled" },
    { harvestDate: new Date(0) },
    { harvestDate: new Date("invalid") },
    { availableKg: 4 },
    { availableKg: NaN },
  ])("rechecks batch availability %j", async (patch) => {
    batch = patch === null ? null : { ...batch, ...patch };
    await expect(initOrderPayment(buyerEmail, orderId)).rejects.toMatchObject({
      status: 409,
    });
    expect(initiatePayment).not.toHaveBeenCalled();
  });

  it.each([
    "buyerName",
    "buyerPhone",
    "deliveryAddress",
    "deliveryDistrict",
    "deliveryPostcode",
  ])("returns 400 for missing stored customer %s", async (key) => {
    delete order![key];
    await expect(initOrderPayment(buyerEmail, orderId)).rejects.toMatchObject({
      status: 400,
    });
    expect(CheckoutAttempt.create).not.toHaveBeenCalled();
  });

  it("uses the stored total and customer snapshots, and persists the gateway session", async () => {
    const result = await initOrderPayment(buyerEmail, orderId);
    expect(initiatePayment).toHaveBeenCalledWith({
      tranId: result.tranId,
      amount: 125.5,
      productName: "Stored Mango",
      itemCount: 1,
      customer: {
        name: "Stored Buyer",
        email: buyerEmail,
        phone: "01712345678",
        address: "House 1",
        city: "Dhaka",
        postcode: "1200",
      },
    });
    expect(records.get(orderId)).toMatchObject({
      state: "ready",
      tranId: result.tranId,
      sessionKey: "session-1",
      gatewayUrl,
      amount: 125.5,
      currency: "BDT",
    });
  });

  it("does not claim an attempt when configuration is disabled", async () => {
    vi.mocked(assertPaymentGatewayConfigured).mockImplementationOnce(() => {
      throw new PaymentGatewayError("NOT_CONFIGURED");
    });
    await expect(initOrderPayment(buyerEmail, orderId)).rejects.toMatchObject({
      status: 503,
    });
    expect(CheckoutAttempt.create).not.toHaveBeenCalled();
  });
});

describe("checkout concurrency, reuse and failures", () => {
  it("does not contact the provider when the atomic claim fails", async () => {
    vi.mocked(CheckoutAttempt.findOneAndUpdate).mockRejectedValueOnce(
      new Error("DB unavailable"),
    );
    await expect(initOrderPayment(buyerEmail, orderId)).rejects.toMatchObject({
      status: 503,
      message: "Unable to claim checkout attempt",
    });
    expect(initiatePayment).not.toHaveBeenCalled();
  });

  it("does not contact the provider when persisting a new claim fails", async () => {
    vi.mocked(CheckoutAttempt.create).mockRejectedValueOnce(
      new Error("DB unavailable"),
    );
    await expect(initOrderPayment(buyerEmail, orderId)).rejects.toMatchObject({
      status: 503,
    });
    expect(initiatePayment).not.toHaveBeenCalled();
  });

  it("retains a closed claim when recording a gateway timeout also fails", async () => {
    vi.mocked(initiatePayment).mockRejectedValueOnce(
      new PaymentGatewayError("TIMED_OUT"),
    );
    vi.mocked(CheckoutAttempt.updateOne).mockRejectedValueOnce(
      new Error("DB unavailable"),
    );
    await expect(initOrderPayment(buyerEmail, orderId)).rejects.toMatchObject({
      status: 503,
    });
    expect(records.get(orderId)?.state).toBe("initiating");
    await expect(initOrderPayment(buyerEmail, orderId)).rejects.toMatchObject({
      status: 409,
    });
    expect(initiatePayment).toHaveBeenCalledTimes(1);
  });
  it("allows only one concurrent gateway request per order", async () => {
    let finish!: (value: { sessionKey: string; gatewayUrl: string }) => void;
    let started!: () => void;
    const called = new Promise<void>((resolve) => {
      started = resolve;
    });
    vi.mocked(initiatePayment).mockImplementationOnce(() => {
      started();
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    const first = initOrderPayment(buyerEmail, orderId);
    await called;
    await expect(initOrderPayment(buyerEmail, orderId)).rejects.toMatchObject({
      status: 409,
    });
    expect(initiatePayment).toHaveBeenCalledTimes(1);
    finish({ sessionKey: "session-1", gatewayUrl });
    await first;
  });

  it("reuses an existing ready session without another provider request", async () => {
    const first = await initOrderPayment(buyerEmail, orderId);
    expect(await initOrderPayment(buyerEmail, orderId)).toEqual(first);
    expect(initiatePayment).toHaveBeenCalledTimes(1);
  });

  it.each(["expired", "changed-amount", "unsafe-url", "missing-session"])(
    "blocks %s sessions without opening another checkout",
    async (condition) => {
      await initOrderPayment(buyerEmail, orderId);
      const attempt = records.get(orderId)!;
      if (condition === "expired") attempt.reusableUntil = new Date(0);
      if (condition === "changed-amount") order!.totalAmount = 150;
      if (condition === "unsafe-url")
        attempt.gatewayUrl = "https://evil.com/pay";
      if (condition === "missing-session") delete attempt.sessionKey;
      await expect(initOrderPayment(buyerEmail, orderId)).rejects.toMatchObject(
        { status: 409 },
      );
      expect(initiatePayment).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["TIMED_OUT", "REQUEST_FAILED", "INVALID_RESPONSE"] as const)(
    "blocks retries after uncertain %s",
    async (code) => {
      vi.mocked(initiatePayment).mockRejectedValueOnce(
        new PaymentGatewayError(code),
      );
      await expect(initOrderPayment(buyerEmail, orderId)).rejects.toMatchObject(
        { code },
      );
      expect(records.get(orderId)?.state).toBe("uncertain");
      await expect(initOrderPayment(buyerEmail, orderId)).rejects.toMatchObject(
        { status: 409 },
      );
      expect(initiatePayment).toHaveBeenCalledTimes(1);
    },
  );

  it("allows a new crypto transaction ID only after definitive rejection", async () => {
    vi.mocked(initiatePayment).mockRejectedValueOnce(
      new PaymentGatewayError("PROVIDER_REJECTED"),
    );
    await expect(initOrderPayment(buyerEmail, orderId)).rejects.toMatchObject({
      status: 502,
    });
    const priorTranId = records.get(orderId)!.tranId;
    expect(records.get(orderId)?.state).toBe("rejected");
    const next = await initOrderPayment(buyerEmail, orderId);
    expect(next.tranId).not.toBe(priorTranId);
    expect(initiatePayment).toHaveBeenCalledTimes(2);
  });

  it("keeps a failed session persistence claim closed to retries", async () => {
    vi.mocked(CheckoutAttempt.updateOne).mockRejectedValueOnce(
      new Error("write failed"),
    );
    await expect(initOrderPayment(buyerEmail, orderId)).rejects.toMatchObject({
      status: 503,
    });
    expect(records.get(orderId)?.state).toBe("initiating");
    await expect(initOrderPayment(buyerEmail, orderId)).rejects.toMatchObject({
      status: 409,
    });
    expect(initiatePayment).toHaveBeenCalledTimes(1);
  });

  it("sanitizes unknown provider errors and retains an uncertain attempt", async () => {
    vi.mocked(initiatePayment).mockRejectedValueOnce(
      new Error("secret-password"),
    );
    await expect(initOrderPayment(buyerEmail, orderId)).rejects.toMatchObject({
      status: 502,
      message: "Payment gateway request failed",
    });
    expect(records.get(orderId)?.state).toBe("uncertain");
  });
});
