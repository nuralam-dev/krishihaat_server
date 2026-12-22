import type { Request, RequestHandler, Response } from "express";
import mongoose from "mongoose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const flags = vi.hoisted(() => ({
  STRIPE_CHECKOUT_ENABLED: true,
  CLIENT_URL: "http://localhost:3000/base",
}));
const createSession = vi.hoisted(() => vi.fn());
vi.mock("./stripe.config.js", () => ({
  getStripeClient: () => ({
    checkout: { sessions: { create: createSession } },
  }),
}));
vi.mock("../../config/env.js", () => ({ env: flags }));
vi.mock("./payment.gateway.js", async (original) => ({
  ...(await original<typeof import("./payment.gateway.js")>()),
  validatePayment: vi.fn(),
  queryTransaction: vi.fn(),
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
import paymentRouter from "./payment.route.js";
import { validatePayment, queryTransaction } from "./payment.gateway.js";
import {
  CHECKOUT_LOCK_GRACE_MS,
  initStripeCheckout,
  isTrustedStripeCheckoutUrl,
} from "./stripe-checkout.service.js";

const orderId = "507f1f77bcf86cd799439011";
const buyerEmail = "buyer@example.com";
const records = new Map<string, ICheckoutAttempt>();
let order: Record<string, unknown> | null;
let batch: Record<string, unknown> | null;

// Invoke the Express router without HTTP sockets or external infrastructure.
async function post(body: unknown = { orderId }, role?: string) {
  return new Promise<{ status: number; body: unknown }>((resolve, reject) => {
    let responseStatus = 200;
    const req = {
      method: "POST",
      url: "/stripe/checkout",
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
  createSession.mockReset().mockResolvedValue(session());
  flags.STRIPE_CHECKOUT_ENABLED = true;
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
    minOrderKg: 1,
    availableKg: 10,
  };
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

    delete next.sessionId;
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
  expect(validatePayment).not.toHaveBeenCalled();
  expect(queryTransaction).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

function seedLegacyAttempt(state: ICheckoutAttempt["state"] = "ready") {
  records.set(orderId, {
    _id: new mongoose.Types.ObjectId(orderId),
    buyerEmail,
    tranId: "legacy-transaction",
    amount: 125.5,
    currency: "BDT",
    state,
    createdAt: new Date(),
    updatedAt: new Date(),
    sessionKey: "legacy-session",
    gatewayUrl: "https://sandbox.sslcommerz.com/checkout",
  });
}

function session(patch = {}) {
  return {
    id: "cs_test_1",
    url: "https://checkout.stripe.com/c/pay/cs_test_1",
    status: "open",
    livemode: false,
    currency: "bdt",
    amount_total: 12550,
    expires_at: Math.floor(Date.now() / 1000) + 1800,
    ...patch,
  };
}

describe("Stripe checkout", () => {
  it("requires authentication and user role", async () => {
    expect((await post()).status).toBe(401);
    for (const role of ["operator", "admin"])
      expect((await post({ orderId }, role)).status).toBe(403);
    expect((await post({ orderId }, "missing-email")).status).toBe(401);
    expect(Order.findOne).not.toHaveBeenCalled();
  });
  it.each([{}, { orderId: "invalid" }, { orderId, amount: 5 }])(
    "strictly validates %j",
    async (body) => {
      expect((await post(body, "user")).status).toBe(400);
      expect(Order.findOne).not.toHaveBeenCalled();
    },
  );
  it("is disabled before DB reads", async () => {
    flags.STRIPE_CHECKOUT_ENABLED = false;
    expect((await post({ orderId }, "user")).status).toBe(503);
    expect(Order.findOne).not.toHaveBeenCalled();
    expect(createSession).not.toHaveBeenCalled();
  });
  it("hides absent and foreign orders", async () => {
    await expect(
      initStripeCheckout("foreign@example.com", orderId),
    ).rejects.toMatchObject({ status: 404 });
    order = null;
    await expect(initStripeCheckout(buyerEmail, orderId)).rejects.toMatchObject(
      { status: 404 },
    );
    expect(createSession).not.toHaveBeenCalled();
  });
  it("returns 201 and uses stored amount, metadata and stable idempotency", async () => {
    expect(await post({ orderId }, "user")).toEqual({
      status: 201,
      body: {
        success: true,
        data: { orderId, sessionId: "cs_test_1", checkoutUrl: session().url },
      },
    });
    const attempt = records.get(orderId)!;
    expect(createSession).toHaveBeenCalledWith(
      {
        mode: "payment",
        allowed_payment_method_types: ["card"],
        adaptive_pricing: { enabled: false },
        line_items: [
          {
            price_data: {
              currency: "bdt",
              unit_amount: 12550,
              product_data: { name: "Stored Mango" },
            },
            quantity: 1,
          },
        ],
        metadata: { orderId, attemptId: attempt.attemptId },
        payment_intent_data: {
          metadata: { orderId, attemptId: attempt.attemptId },
        },
        success_url: `http://localhost:3000/payment/success?orderId=${orderId}`,
        cancel_url: `http://localhost:3000/payment/cancel?orderId=${orderId}`,
      },
      { idempotencyKey: `stripe-checkout:${orderId}:${attempt.attemptId}` },
    );
    expect(attempt).toMatchObject({
      provider: "stripe",
      state: "ready",
      amount: 125.5,
      sessionId: "cs_test_1",
    });
  });
  it.each([NaN, Infinity, 0, 125.555, 500000.01])(
    "rejects invalid amount %s",
    async (amount) => {
      order!.totalAmount = amount;
      await expect(
        initStripeCheckout(buyerEmail, orderId),
      ).rejects.toMatchObject({ status: 400 });
      expect(createSession).not.toHaveBeenCalled();
    },
  );
  it.each([{ status: "confirmed" }, { paymentStatus: "paid" }])(
    "rejects ineligible order %j",
    async (patch) => {
      Object.assign(order!, patch);
      await expect(
        initStripeCheckout(buyerEmail, orderId),
      ).rejects.toMatchObject({ status: 409 });
    },
  );
  it.each([
    { availableKg: 1 },
    { status: "cancelled" },
    { harvestDate: new Date(0) },
    { harvestDate: new Date("invalid") },
    { minOrderKg: 6 },
    { minOrderKg: NaN },
  ])("rejects unavailable batch %j", async (patch) => {
    Object.assign(batch!, patch);
    await expect(initStripeCheckout(buyerEmail, orderId)).rejects.toMatchObject(
      { status: 409 },
    );
    expect(createSession).not.toHaveBeenCalled();
  });
  it("reuses a ready session", async () => {
    const first = await initStripeCheckout(buyerEmail, orderId);
    expect(await initStripeCheckout(buyerEmail, orderId)).toEqual(first);
    expect(createSession).toHaveBeenCalledTimes(1);
  });
  it("serializes simultaneous Stripe requests", async () => {
    let finish!: (value: ReturnType<typeof session>) => void;
    let started!: () => void;
    const called = new Promise<void>((resolve) => {
      started = resolve;
    });
    createSession.mockImplementationOnce(() => {
      started();
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    const first = initStripeCheckout(buyerEmail, orderId);
    await called;
    await expect(initStripeCheckout(buyerEmail, orderId)).rejects.toMatchObject(
      { status: 409 },
    );
    finish(session());
    await first;
    expect(createSession).toHaveBeenCalledTimes(1);
  });
  it("can replace a definitively rejected SSLCommerz attempt", async () => {
    seedLegacyAttempt();
    records.get(orderId)!.state = "rejected";
    await initStripeCheckout(buyerEmail, orderId);
    expect(records.get(orderId)).toMatchObject({
      provider: "stripe",
      state: "ready",
    });
    const update = vi.mocked(CheckoutAttempt.findOneAndUpdate).mock
      .lastCall![1]!;
    const setKeys = Object.keys(update.$set ?? {});
    expect(
      Object.keys(update.$unset ?? {}).some((key) => setKeys.includes(key)),
    ).toBe(false);
  });
  it.each([
    "initiating",
    "uncertain",
    "review",
  ] as const)("preserves unresolved legacy %s attempts", async (state) => {
    seedLegacyAttempt(state);
    const before = { ...records.get(orderId)! };
    await expect(initStripeCheckout(buyerEmail, orderId)).rejects.toMatchObject(
      { status: 409 },
    );
    expect(createSession).not.toHaveBeenCalled();
    expect(records.get(orderId)).toEqual(before);
  });
  it.each([
    "ready",
    "failed",
    "cancelled",
  ] as const)(
    "replaces a legacy %s attempt that can no longer be paid",
    async (state) => {
      seedLegacyAttempt(state);
      await expect(
        initStripeCheckout(buyerEmail, orderId),
      ).resolves.toMatchObject({ orderId, sessionId: "cs_test_1" });
      expect(createSession).toHaveBeenCalledTimes(1);
      expect(records.get(orderId)).toMatchObject({
        provider: "stripe",
        state: "ready",
        attemptId: expect.any(String),
      });
      // The stale session identity never survives into the new claim.
      expect(records.get(orderId)!.sessionKey).toBeUndefined();
    },
  );
  it("sanitizes gateway failure and prevents a second request", async () => {
    createSession.mockRejectedValueOnce(new Error("sk_test_secret"));
    await expect(initStripeCheckout(buyerEmail, orderId)).rejects.toMatchObject(
      {
        status: 502,
        message: "Stripe checkout request failed",
      },
    );
    expect(records.get(orderId)?.state).toBe("uncertain");
    await expect(initStripeCheckout(buyerEmail, orderId)).rejects.toMatchObject(
      { status: 409 },
    );
    expect(createSession).toHaveBeenCalledTimes(1);
  });
  it.each([
    { url: "https://evil.com/c/pay/x" },
    { url: "http://checkout.stripe.com/c/pay/x" },
    { url: "https://checkout.stripe.com.evil.com/c/pay/x" },
    { livemode: true },
    { status: "complete" },
    { currency: "usd" },
    { amount_total: 1 },
  ])("rejects unsafe gateway response %j", async (patch) => {
    createSession.mockResolvedValueOnce(session(patch));
    await expect(initStripeCheckout(buyerEmail, orderId)).rejects.toMatchObject(
      { status: 502 },
    );
    expect(records.get(orderId)?.state).toBe("uncertain");
  });
  it("records the provider session id before rejecting the gateway url", async () => {
    createSession.mockResolvedValueOnce(
      session({ url: "https://evil.example/c/pay/cs_test_1" }),
    );
    await expect(initStripeCheckout(buyerEmail, orderId)).rejects.toMatchObject(
      { status: 502 },
    );
    expect(records.get(orderId)).toMatchObject({
      state: "uncertain",
      sessionId: "cs_test_1",
    });
  });
  it("replaces an expired ready session with a fresh checkout", async () => {
    await initStripeCheckout(buyerEmail, orderId);
    records.get(orderId)!.reusableUntil = new Date(0);
    await expect(initStripeCheckout(buyerEmail, orderId)).resolves.toMatchObject(
      { orderId, sessionId: "cs_test_1" },
    );
    expect(createSession).toHaveBeenCalledTimes(2);
    expect(records.get(orderId)).toMatchObject({
      provider: "stripe",
      state: "ready",
    });
  });
  it("replaces a ready session whose checkout url is missing", async () => {
    await initStripeCheckout(buyerEmail, orderId);
    delete records.get(orderId)!.gatewayUrl;
    await expect(initStripeCheckout(buyerEmail, orderId)).resolves.toMatchObject(
      { orderId, sessionId: "cs_test_1" },
    );
    expect(createSession).toHaveBeenCalledTimes(2);
  });
  it.each(["initiating", "uncertain"] as const)(
    "replaces an abandoned %s claim after the grace period",
    async (state) => {
      seedLegacyAttempt(state);
      records.get(orderId)!.updatedAt = new Date(
        Date.now() - CHECKOUT_LOCK_GRACE_MS - 1000,
      );
      await expect(
        initStripeCheckout(buyerEmail, orderId),
      ).resolves.toMatchObject({ orderId, sessionId: "cs_test_1" });
      expect(createSession).toHaveBeenCalledTimes(1);
      expect(records.get(orderId)).toMatchObject({ state: "ready" });
    },
  );
  it("never replaces a claim that still holds settlement evidence", async () => {
    await initStripeCheckout(buyerEmail, orderId);
    const attempt = records.get(orderId)!;
    attempt.reusableUntil = new Date(0);
    attempt.settlementOutcome = "manual_review";
    await expect(initStripeCheckout(buyerEmail, orderId)).rejects.toMatchObject(
      { status: 409 },
    );
    expect(createSession).toHaveBeenCalledTimes(1);
  });
  it("retains the claim if session persistence fails", async () => {
    vi.mocked(CheckoutAttempt.updateOne).mockRejectedValueOnce(
      new Error("DB unavailable"),
    );
    await expect(initStripeCheckout(buyerEmail, orderId)).rejects.toMatchObject(
      { status: 503 },
    );
    await expect(initStripeCheckout(buyerEmail, orderId)).rejects.toMatchObject(
      { status: 409 },
    );
    expect(createSession).toHaveBeenCalledTimes(1);
  });
});

describe("isTrustedStripeCheckoutUrl", () => {
  it.each([
    "https://checkout.stripe.com/c/pay/cs_test_abc123",
    "https://checkout.stripe.com/g/pay/cs_test_abc123",
    // Query and fragment travel untouched with the original string.
    "https://checkout.stripe.com/g/pay/cs_test_abc123?session_id=cs_test_abc123#frag",
    "https://checkout.stripe.com/c/pay/cs_test_abc123#frag",
  ])("accepts trusted checkout url %s", (value) => {
    expect(isTrustedStripeCheckoutUrl(value)).toBe(true);
  });

  it.each([
    "https://evil.com/c/pay/cs_test_abc123",
    "https://checkout.stripe.com.evil.com/c/pay/cs_test_abc123",
    "https://evilcheckout.stripe.com/g/pay/cs_test_abc123",
    "http://checkout.stripe.com/g/pay/cs_test_abc123",
    "https://checkout.stripe.com:8443/g/pay/cs_test_abc123",
    "https://user:pass@checkout.stripe.com/g/pay/cs_test_abc123",
    // Prefix with no session id is not a payment link.
    "https://checkout.stripe.com/c/pay/",
    "https://checkout.stripe.com/g/pay/",
    "https://checkout.stripe.com/other/pay/cs_test_abc123",
    "not a url",
    "",
  ])("rejects untrusted checkout url %s", (value) => {
    expect(isTrustedStripeCheckoutUrl(value)).toBe(false);
  });

  it("accepts the observed g/pay gateway url end to end", async () => {
    createSession.mockResolvedValueOnce(
      session({ url: "https://checkout.stripe.com/g/pay/cs_test_1" }),
    );
    await expect(initStripeCheckout(buyerEmail, orderId)).resolves.toEqual({
      orderId,
      sessionId: "cs_test_1",
      checkoutUrl: "https://checkout.stripe.com/g/pay/cs_test_1",
    });
    expect(records.get(orderId)).toMatchObject({
      state: "ready",
      gatewayUrl: "https://checkout.stripe.com/g/pay/cs_test_1",
    });
  });
});
