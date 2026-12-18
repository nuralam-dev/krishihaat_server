import type { Request, Response } from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const flags = vi.hoisted(() => ({
  SSLCOMMERZ_CHECKOUT_ENABLED: true as unknown,
  STRIPE_CHECKOUT_ENABLED: true,
}));
vi.mock("../../config/env.js", () => ({ env: flags }));
const authenticate = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error("Retired endpoint must not authenticate");
  }),
);
vi.mock("../../middlewares/requireAuth.js", () => ({
  requireAuth: authenticate,
}));

import { CheckoutAttempt } from "./checkout-attempt.model.js";
import { Payment } from "./payment.model.js";
import { Order } from "../order/order.model.js";
import paymentRouter from "./payment.route.js";

async function post(body: unknown, authorization?: string) {
  return new Promise<{ status: number; body: unknown }>((resolve, reject) => {
    let status = 200;
    const req = {
      method: "POST",
      url: "/init",
      body,
      headers: { authorization },
      query: {},
      params: {},
    } as unknown as Request;
    const res = {
      locals: {},
      status(value: number) {
        status = value;
        return this;
      },
      json(value: unknown) {
        resolve({ status, body: value });
        return this;
      },
    } as unknown as Response;
    paymentRouter(req, res, reject);
  });
}

const forbidden: Array<ReturnType<typeof vi.fn>> = [];
const fetchMock = vi.fn(() => {
  throw new Error("Forbidden gateway call");
});
beforeEach(() => {
  forbidden.length = 0;
  fetchMock.mockClear();
  authenticate.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  for (const model of [CheckoutAttempt, Payment, Order]) {
    for (const method of [
      "findOne",
      "findOneAndUpdate",
      "create",
      "updateOne",
      "deleteOne",
    ] as const)
      forbidden.push(
        vi.spyOn(model, method).mockImplementation(() => {
          throw new Error("Retired endpoint must not access database");
        }),
      );
  }
});
afterEach(() => {
  expect(fetchMock).not.toHaveBeenCalled();
  expect(authenticate).not.toHaveBeenCalled();
  for (const operation of forbidden) expect(operation).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("permanently retired POST /api/payments/init", () => {
  it.each([true, "true", false, "false", undefined])(
    "returns 410 regardless of stale legacy enable flag %j",
    async (flag) => {
      flags.SSLCOMMERZ_CHECKOUT_ENABLED = flag;
      for (const auth of [undefined, "user", "operator", "admin"])
        expect(
          await post({ orderId: "507f1f77bcf86cd799439011" }, auth),
        ).toEqual({
          status: 410,
          body: {
            success: false,
            message:
              "SSLCommerz checkout has been retired. Use POST /api/payments/stripe/checkout.",
          },
        });
    },
  );
  it.each([undefined, {}, { orderId: "invalid", amount: 1 }])(
    "returns a safe migration response for obsolete bodies %j",
    async (body) => {
      expect((await post(body)).status).toBe(410);
    },
  );
});
