import type { Request, RequestHandler, Response } from "express";
import mongoose from "mongoose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../config/env.js", () => ({ env: {} }));
vi.mock("../../middlewares/requireAuth.js", () => ({
  requireAuth: ((req, res, next) => {
    const role = req.headers.authorization;
    if (!role) {
      res
        .status(401)
        .json({ success: false, message: "Authentication required" });
      return;
    }
    req.user = {
      id: "buyer-id",
      email:
        role === "other-user"
          ? "other@example.com"
          : role === "missing-email"
            ? ""
            : "buyer@example.com",
      role: role === "operator" || role === "admin" ? role : "user",
      isVerified: true,
    };
    next();
  }) satisfies RequestHandler,
}));

import { Order } from "../order/order.model.js";
import { CheckoutAttempt } from "./checkout-attempt.model.js";
import { Payment } from "./payment.model.js";
import paymentRouter from "./payment.route.js";

type Row = Record<string, unknown>;
const orderId = new mongoose.Types.ObjectId("507f1f77bcf86cd799439011");
const batchId = new mongoose.Types.ObjectId("507f1f77bcf86cd799439012");
const buyerEmail = "buyer@example.com";
const createdAt = new Date("2026-12-01T10:00:00.000Z");
let order: Row | null;
let payments: Row[];
let attempt: Row | null;
const fetchMock = vi.fn();
const forbidden: Array<ReturnType<typeof vi.fn>> = [];
const sort = vi.fn();

function match(row: Row | null, filter: Row): boolean {
  return (
    row !== null &&
    Object.entries(filter).every(
      ([key, expected]) => String(row[key]) === String(expected),
    )
  );
}
function payment(patch: Row = {}): Row {
  return {
    _id: new mongoose.Types.ObjectId(),
    orderId,
    buyerEmail,
    tranId: "payment-tran",
    status: "FAILED",
    currency: "BDT",
    createdAt,
    ...patch,
  };
}
function checkout(patch: Row = {}): Row {
  return {
    _id: orderId,
    buyerEmail,
    tranId: "checkout-tran",
    state: "ready",
    currency: "BDT",
    ...patch,
  };
}

interface HttpResult {
  status: number;
  body: { success: boolean; message?: string; data?: Row };
  headers: Record<string, string>;
}
async function get(
  id = String(orderId),
  auth = "user",
  query: Row = {},
): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    let status = 200;
    const headers: Record<string, string> = {};
    const req = {
      method: "GET",
      url: `/result/${id}`,
      headers: { authorization: auth || undefined },
      query,
      params: {},
    } as unknown as Request;
    const res = {
      locals: {},
      setHeader(key: string, value: string) {
        headers[key] = value;
      },
      status(value: number) {
        status = value;
        return this;
      },
      json(value: HttpResult["body"]) {
        resolve({
          status,
          headers,
          body: JSON.parse(JSON.stringify(value)) as HttpResult["body"],
        });
        return this;
      },
    } as unknown as Response;
    paymentRouter(req, res, (error?: unknown) => {
      if (error instanceof Error && "status" in error)
        resolve({
          status: Number(error.status),
          headers,
          body: { success: false, message: error.message },
        });
      else reject(error ?? new Error("Unhandled payment result route"));
    });
  });
}

beforeEach(() => {
  order = {
    _id: orderId,
    batchId,
    buyerEmail,
    batchTitle: "Stored Mango batch",
    cropName: "Mango",
    image: "https://example.com/mango.png",
    quantityKg: 5,
    totalAmount: 125.5,
    status: "pending",
    paymentStatus: "unpaid",
    createdAt,
  };
  payments = [];
  attempt = null;
  fetchMock.mockReset().mockRejectedValue(new Error("Forbidden gateway call"));
  vi.stubGlobal("fetch", fetchMock);
  forbidden.length = 0;
  forbidden.push(
    vi.spyOn(mongoose, "startSession").mockImplementation(() => {
      throw new Error("Forbidden session");
    }),
  );
  for (const model of [Order, Payment, CheckoutAttempt]) {
    for (const method of [
      "create",
      "updateOne",
      "findOneAndUpdate",
      "deleteOne",
    ] as const) {
      forbidden.push(
        vi.spyOn(model, method).mockImplementation(() => {
          throw new Error("Forbidden mutation");
        }),
      );
    }
  }
  vi.spyOn(Order, "findOne").mockImplementation(((filter: Row) => ({
    lean: async () => (match(order, filter) ? order : null),
  })) as never);
  sort.mockReset().mockReturnThis();
  vi.spyOn(Payment, "find").mockImplementation(((filter: Row) => ({
    sort,
    lean: async () =>
      payments
        .filter((row) => match(row, filter))
        .sort(
          (a, b) =>
            Number(b.createdAt) - Number(a.createdAt) ||
            String(b._id).localeCompare(String(a._id)),
        ),
  })) as never);
  vi.spyOn(CheckoutAttempt, "findOne").mockImplementation(((filter: Row) => ({
    lean: async () => (match(attempt, filter) ? attempt : null),
  })) as never);
});
afterEach(() => {
  expect(fetchMock).not.toHaveBeenCalled();
  for (const mutation of forbidden) expect(mutation).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("GET /api/payments/result/:orderId ownership and contract", () => {
  it("requires authentication and excludes operator/admin roles", async () => {
    expect((await get(String(orderId), "")).status).toBe(401);
    expect((await get(String(orderId), "operator")).status).toBe(403);
    expect((await get(String(orderId), "admin")).status).toBe(403);
    expect((await get(String(orderId), "missing-email")).status).toBe(401);
    expect(Order.findOne).not.toHaveBeenCalled();
  });

  it.each(["invalid", "1234", "g".repeat(24), "a".repeat(23), "a".repeat(25)])(
    "validates ObjectId %s before DB reads",
    async (id) => {
      expect((await get(id)).status).toBe(400);
      expect(Order.findOne).not.toHaveBeenCalled();
    },
  );

  it("returns the same 404 for missing and non-owned orders, without reading payment data", async () => {
    const foreign = await get(String(orderId), "other-user");
    expect(foreign).toMatchObject({
      status: 404,
      body: { success: false, message: "Order not found" },
    });
    expect(Order.findOne).toHaveBeenCalledWith(
      { _id: String(orderId), buyerEmail: "other@example.com" },
      expect.any(Object),
    );
    order = null;
    const missing = await get();
    expect(missing.body).toEqual(foreign.body);
    expect(missing.status).toBe(404);
    expect(Payment.find).not.toHaveBeenCalled();
    expect(CheckoutAttempt.findOne).not.toHaveBeenCalled();
  });

  it("returns exactly the safe contract with nullable tranId and the order timestamp", async () => {
    expect(await get()).toEqual({
      status: 200,
      headers: { "Cache-Control": "no-store" },
      body: {
        success: true,
        data: {
          orderId: String(orderId),
          batchId: String(batchId),
          batchTitle: "Stored Mango batch",
          cropName: "Mango",
          image: "https://example.com/mango.png",
          quantityKg: 5,
          totalAmount: 125.5,
          currency: "BDT",
          tranId: null,
          provider: null,
          orderStatus: "pending",
          paymentStatus: "unpaid",
          outcome: "pending",
          createdAt: createdAt.toISOString(),
        },
      },
    });
    expect(Payment.find).toHaveBeenCalledWith(
      { orderId, buyerEmail },
      expect.any(Object),
    );
    expect(CheckoutAttempt.findOne).toHaveBeenCalledWith(
      { _id: orderId, buyerEmail },
      expect.any(Object),
    );
    expect(sort).toHaveBeenCalledWith({ createdAt: -1, _id: -1 });
  });

  it("ignores forged query/callback outcome, buyer and transaction parameters", async () => {
    const response = await get(String(orderId), "user", {
      outcome: "settled",
      status: "VALID",
      paymentStatus: "paid",
      buyerEmail: "other@example.com",
      tranId: "forged",
      val_id: "forged",
    });
    expect(response.body.data).toMatchObject({
      outcome: "pending",
      paymentStatus: "unpaid",
      tranId: null,
    });
    expect(Order.findOne).toHaveBeenCalledWith(
      { _id: String(orderId), buyerEmail },
      expect.any(Object),
    );
  });

  it("does not expose secrets or internal review details even if records contain extra fields", async () => {
    Object.assign(order!, {
      buyerPhone: "private-phone",
      deliveryAddress: "private-address",
      sessionKey: "private-session",
    });
    payments = [
      payment({
        valId: "private-val",
        store_passwd: "private-password",
        raw: "private-provider",
      }),
    ];
    attempt = checkout({
      settlementOutcome: "manual_review",
      settlementReason: "risk_review",
      sessionKey: "private-session",
      verifiedPayment: { valId: "private-val", riskLevel: 1 },
    });
    const response = await get();
    expect(response.body.data?.outcome).toBe("manual_review");
    expect(JSON.stringify(response)).not.toMatch(
      /private-|risk_review|settlementReason|verifiedPayment|sessionKey|valId/,
    );
    expect(Object.keys(response.body.data!).sort()).toEqual(
      [
        "orderId",
        "batchId",
        "batchTitle",
        "cropName",
        "image",
        "quantityKg",
        "totalAmount",
        "currency",
        "tranId",
        "provider",
        "orderStatus",
        "paymentStatus",
        "outcome",
        "createdAt",
      ].sort(),
    );
    expect(vi.mocked(Payment.find).mock.calls[0][1]).toEqual({
      _id: 0,
      tranId: 1,
      provider: 1,
      status: 1,
      currency: 1,
      settlementOutcome: 1,
    });
  });

  it("excludes other buyers' payment/attempt records even for the same order ID", async () => {
    payments = [
      payment({
        buyerEmail: "other@example.com",
        status: "VALID",
        settlementOutcome: "refund_pending",
      }),
    ];
    attempt = checkout({
      buyerEmail: "other@example.com",
      settlementOutcome: "manual_review",
    });
    expect((await get()).body.data).toMatchObject({
      outcome: "pending",
      tranId: null,
    });
  });
});

describe("persisted payment result outcomes", () => {
  it.each(["confirmed", "dispatched", "delivered"])(
    "maps paid %s orders to settled and ignores old failures",
    async (status) => {
      Object.assign(order!, { status, paymentStatus: "paid" });
      payments = [
        payment({ tranId: "new-failure" }),
        payment({
          status: "VALID",
          settlementOutcome: "settled",
          tranId: "paid-tran",
        }),
      ];
      attempt = checkout({ state: "failed", callbackOutcome: "failed" });
      expect((await get()).body.data).toMatchObject({
        outcome: "settled",
        tranId: "paid-tran",
      });
    },
  );

  it("supports legacy paid orders without a receipt and avoids attaching a failed tranId", async () => {
    order!.paymentStatus = "paid";
    payments = [payment()];
    expect((await get()).body.data).toMatchObject({
      outcome: "settled",
      tranId: null,
    });
  });

  it("maps the persisted order refund flag without claiming refund completion", async () => {
    order!.paymentStatus = "refund_pending";
    payments = [payment({ status: "VALID", tranId: "refund-tran" })];
    expect((await get()).body.data).toMatchObject({
      outcome: "refund_pending",
      tranId: "refund-tran",
    });
  });

  it("shows a separately recorded refund obligation even when the order is already paid", async () => {
    order!.paymentStatus = "paid";
    payments = [
      payment({
        status: "VALID",
        settlementOutcome: "settled",
        tranId: "paid-tran",
      }),
      payment({
        status: "VALID",
        settlementOutcome: "refund_pending",
        tranId: "extra-payment",
      }),
    ];
    expect((await get()).body.data).toMatchObject({
      outcome: "refund_pending",
      tranId: "extra-payment",
      paymentStatus: "paid",
    });
  });

  it("maps a persisted checkout refund outcome", async () => {
    attempt = checkout({
      state: "refund_pending",
      settlementOutcome: "refund_pending",
    });
    expect((await get()).body.data).toMatchObject({
      outcome: "refund_pending",
      tranId: "checkout-tran",
    });
  });

  it.each(["risk_review", "terminal_payment_conflict", "existing_payment"])(
    "maps explicit manual review %s without leaking its reason",
    async (reason) => {
      attempt = checkout({
        state: "review",
        settlementOutcome: "manual_review",
        settlementReason: reason,
      });
      expect((await get()).body.data).toMatchObject({
        outcome: "manual_review",
        tranId: "checkout-tran",
      });
    },
  );

  it.each(["payment_conflict", "order_missing"])(
    "maps durable callback review %s",
    async (reason) => {
      attempt = checkout({
        state: "review",
        callbackOutcome: "pending",
        callbackReason: reason,
      });
      expect((await get()).body.data?.outcome).toBe("manual_review");
    },
  );

  it.each(["initiating", "ready", "uncertain", "rejected", "review"])(
    "returns consistent pending for unresolved %s attempts",
    async (state) => {
      attempt = checkout({ state });
      payments = [payment({ tranId: "old-failed-attempt" })];
      expect((await get()).body.data).toMatchObject({
        outcome: "pending",
        tranId: "checkout-tran",
      });
    },
  );

  it.each(["verification_failed", "verification_mismatch"])(
    "keeps %s pending",
    async (settlementOutcome) => {
      attempt = checkout({ state: "review", settlementOutcome });
      expect((await get()).body.data?.outcome).toBe("pending");
    },
  );

  it.each(["failed", "cancelled"])(
    "maps a verified %s checkout without confusing cancellation with order failure",
    async (state) => {
      order!.status = "failed";
      attempt = checkout({ state, callbackOutcome: state });
      payments = [
        payment({
          tranId: "checkout-tran",
          status: state === "failed" ? "FAILED" : "CANCELLED",
        }),
      ];
      expect((await get()).body.data).toMatchObject({
        outcome: state,
        orderStatus: "failed",
        tranId: "checkout-tran",
      });
    },
  );

  it.each(["FAILED", "CANCELLED"])(
    "maps terminal payment history %s without an attempt",
    async (status) => {
      payments = [payment({ status })];
      expect((await get()).body.data?.outcome).toBe(
        status === "FAILED" ? "failed" : "cancelled",
      );
    },
  );

  it("uses deterministic latest terminal history", async () => {
    payments = [
      payment({ status: "FAILED", createdAt: new Date("2026-12-01") }),
      payment({
        status: "CANCELLED",
        createdAt: new Date("2026-12-02"),
        tranId: "new-cancel",
      }),
    ];
    expect((await get()).body.data).toMatchObject({
      outcome: "cancelled",
      tranId: "new-cancel",
    });
  });

  it("holds legacy VALID receipts without settled order state for review", async () => {
    payments = [payment({ status: "VALID" })];
    expect((await get()).body.data?.outcome).toBe("manual_review");
  });

  it("keeps inconsistent/stale unpaid order snapshots pending even with a settled receipt", async () => {
    payments = [payment({ status: "VALID", settlementOutcome: "settled" })];
    attempt = checkout({ state: "settled", settlementOutcome: "settled" });
    expect((await get()).body.data).toMatchObject({
      outcome: "pending",
      paymentStatus: "unpaid",
    });
  });

  it.each(["failed", "cancelled"])(
    "maps order-only terminal state %s",
    async (status) => {
      order!.status = status;
      expect((await get()).body.data).toMatchObject({
        outcome: status,
        tranId: null,
      });
    },
  );

  it("does not infer settlement from confirmed order status alone", async () => {
    order!.status = "confirmed";
    expect((await get()).body.data?.outcome).toBe("pending");
  });

  it("keeps results usable with checkout disabled and credentials omitted", async () => {
    const config = await vi.importActual<typeof import("./payment.config.js")>(
      "./payment.config.js",
    );
    expect(
      config.sslCommerzConfigSchema.parse({}).SSLCOMMERZ_CHECKOUT_ENABLED,
    ).toBe(false);
    expect((await get()).status).toBe(200);
  });
});

describe("Stripe and legacy persisted result evidence", () => {
  function stripeAttempt(patch: Row = {}) {
    return checkout({
      provider: "stripe",
      tranId: "internal-attempt-uuid",
      sessionId: "cs_private",
      attemptId: "internal-attempt-uuid",
      gatewayUrl: "https://checkout.stripe.com/c/pay/private",
      stripeEventId: "evt_private",
      ...patch,
    });
  }

  it("returns the paid Stripe intent from the receipt instead of the attempt UUID", async () => {
    Object.assign(order!, { status: "confirmed", paymentStatus: "paid" });
    payments = [
      payment({
        provider: "stripe",
        tranId: "pi_paid",
        status: "VALID",
        settlementOutcome: "settled",
      }),
    ];
    attempt = stripeAttempt({
      paymentIntentId: "pi_paid",
      state: "settled",
      settlementOutcome: "settled",
    });
    expect((await get()).body.data).toMatchObject({
      outcome: "settled",
      provider: "stripe",
      tranId: "pi_paid",
    });
    expect(vi.mocked(CheckoutAttempt.findOne).mock.calls[0][1]).toEqual({
      _id: 0,
      tranId: 1,
      provider: 1,
      paymentIntentId: 1,
      state: 1,
      settlementOutcome: 1,
      callbackOutcome: 1,
      callbackReason: 1,
    });
  });

  it("uses a settled Stripe attempt's persisted intent when the receipt is absent", async () => {
    order!.paymentStatus = "paid";
    attempt = stripeAttempt({
      state: "settled",
      settlementOutcome: "settled",
      paymentIntentId: "pi_paid",
    });
    expect((await get()).body.data).toMatchObject({
      outcome: "settled",
      provider: "stripe",
      tranId: "pi_paid",
    });
  });

  it.each(["initiating", "ready", "uncertain", "review"])(
    "keeps %s Stripe attempts pending without exposing their UUID or URL",
    async (state) => {
      attempt = stripeAttempt({ state });
      const response = await get(String(orderId), "user", {
        outcome: "settled",
        session_id: "cs_forged",
        paymentIntentId: "pi_forged",
        provider: "sslcommerz",
      });
      expect(response.body.data).toMatchObject({
        outcome: "pending",
        provider: "stripe",
        tranId: null,
        paymentStatus: "unpaid",
      });
      expect(JSON.stringify(response)).not.toMatch(
        /internal-attempt|cs_private|checkout.stripe.com|evt_private|sessionId|gatewayUrl|paymentIntentId/,
      );
    },
  );

  it.each([
    ["cancelled", "cancelled"],
    ["failed", "failed"],
  ])(
    "maps persisted Stripe %s sessions without a payment receipt",
    async (state, outcome) => {
      attempt = stripeAttempt({
        state,
        paymentIntentId: state === "failed" ? "pi_failed" : undefined,
      });
      expect((await get()).body.data).toMatchObject({
        outcome,
        provider: "stripe",
        tranId: state === "failed" ? "pi_failed" : null,
      });
    },
  );

  it("returns Stripe refund obligations using the persisted intent", async () => {
    order!.paymentStatus = "refund_pending";
    attempt = stripeAttempt({
      state: "refund_pending",
      settlementOutcome: "refund_pending",
      paymentIntentId: "pi_refund",
    });
    expect((await get()).body.data).toMatchObject({
      outcome: "refund_pending",
      provider: "stripe",
      tranId: "pi_refund",
    });
    payments = [
      payment({
        provider: "stripe",
        status: "VALID",
        tranId: "pi_refund",
        settlementOutcome: "refund_pending",
      }),
    ];
    expect((await get()).body.data).toMatchObject({
      outcome: "refund_pending",
      provider: "stripe",
      tranId: "pi_refund",
    });
  });

  it("keeps explicit Stripe review holds visible even on an already paid order", async () => {
    order!.paymentStatus = "paid";
    payments = [
      payment({
        status: "VALID",
        tranId: "legacy-paid",
        settlementOutcome: "settled",
      }),
    ];
    attempt = stripeAttempt({
      state: "review",
      settlementOutcome: "manual_review",
      paymentIntentId: "pi_review",
      settlementReason: "provider_conflict",
    });
    expect((await get()).body.data).toMatchObject({
      outcome: "manual_review",
      provider: "stripe",
      tranId: "pi_review",
    });
  });

  it("never turns an inconsistent Stripe settlement snapshot into paid", async () => {
    payments = [
      payment({
        provider: "stripe",
        status: "VALID",
        tranId: "pi_paid",
        settlementOutcome: "settled",
      }),
    ];
    attempt = stripeAttempt({
      state: "settled",
      settlementOutcome: "settled",
      paymentIntentId: "pi_paid",
    });
    expect((await get()).body.data).toMatchObject({
      outcome: "pending",
      provider: "stripe",
      tranId: "pi_paid",
      paymentStatus: "unpaid",
    });
  });

  it.each([undefined, "sslcommerz"])(
    "identifies legacy provider %s",
    async (provider) => {
      payments = [
        payment({ provider, status: "VALID", settlementOutcome: "settled" }),
      ];
      order!.paymentStatus = "paid";
      expect((await get()).body.data).toMatchObject({
        outcome: "settled",
        provider: "sslcommerz",
        tranId: "payment-tran",
      });
      payments = [];
      attempt = checkout({ provider, state: "ready" });
      order!.paymentStatus = "unpaid";
      expect((await get()).body.data).toMatchObject({
        outcome: "pending",
        provider: "sslcommerz",
        tranId: "checkout-tran",
      });
    },
  );

  it("selects provider from the financial receipt rather than a newer failed attempt", async () => {
    order!.paymentStatus = "paid";
    payments = [
      payment({
        provider: "stripe",
        status: "VALID",
        tranId: "pi_paid",
        settlementOutcome: "settled",
      }),
    ];
    attempt = checkout({ provider: "sslcommerz", state: "failed" });
    expect((await get()).body.data).toMatchObject({
      outcome: "settled",
      provider: "stripe",
      tranId: "pi_paid",
    });
  });

  it("does not expose foreign Stripe attempts or receipts", async () => {
    attempt = stripeAttempt({
      buyerEmail: "other@example.com",
      settlementOutcome: "settled",
      paymentIntentId: "pi_foreign",
    });
    payments = [
      payment({
        provider: "stripe",
        buyerEmail: "other@example.com",
        status: "VALID",
        tranId: "pi_foreign",
        settlementOutcome: "settled",
      }),
    ];
    expect((await get()).body.data).toMatchObject({
      outcome: "pending",
      provider: null,
      tranId: null,
    });
  });
});
