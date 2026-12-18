import { Readable } from "node:stream";
import type { Request, Response } from "express";
import mongoose from "mongoose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const config = vi.hoisted(() => ({ CLIENT_URL: "https://client.example.com" }));
vi.mock("../../config/env.js", () => ({ env: config }));
vi.mock("./payment.gateway.js", () => ({ queryTransaction: vi.fn() }));
vi.mock("./payment-settlement.service.js", () => ({ settlePayment: vi.fn() }));

import { Order } from "../order/order.model.js";
import { Payment } from "./payment.model.js";
import { CheckoutAttempt } from "./checkout-attempt.model.js";
import { queryTransaction } from "./payment.gateway.js";
import { settlePayment } from "./payment-settlement.service.js";
import callbackRouter from "./payment-callback.route.js";
import {
  isPaymentCallbackUrl,
  paymentRedirectUrl,
} from "./payment-callback.http.js";

type Row = Record<string, unknown>;
type Database = { attempt: Row; order: Row; payments: Row[] };
interface Session {
  draft?: Database;
  endSession: ReturnType<typeof vi.fn>;
  withTransaction: (work: () => Promise<unknown>) => Promise<unknown>;
}
interface Update {
  $set?: Row;
  $unset?: Row;
  $inc?: Record<string, number>;
}
const orderId = new mongoose.Types.ObjectId("507f1f77bcf86cd799439011");
const batchId = new mongoose.Types.ObjectId();
const tranId = "checkout-1";
const terminal = {
  tranId,
  status: "FAILED" as const,
  amount: 125.5,
  currency: "BDT",
};
let db: Database;
let queue: Promise<void>;
let failCreate: boolean;
let sessions: Session[];

function clone<T>(value: T): T {
  if (value instanceof mongoose.Types.ObjectId)
    return new mongoose.Types.ObjectId(value.toHexString()) as T;
  if (value instanceof Date) return new Date(value) as T;
  if (Array.isArray(value)) return value.map(clone) as T;
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, clone(entry)]),
    ) as T;
  return value;
}
function matches(row: Row | undefined, filter: Row): boolean {
  return (
    Boolean(row) &&
    Object.entries(filter).every(([key, expected]) => {
      if (expected && typeof expected === "object" && "$nin" in expected)
        return !(expected.$nin as unknown[]).includes(row![key]);
      return String(row![key]) === String(expected);
    })
  );
}
function find(kind: "attempt" | "order" | "payment", filter: Row) {
  let session: Session | undefined;
  return {
    session(value: Session) {
      session = value;
      return this;
    },
    lean: async () => {
      const source = session?.draft ?? db;
      const row =
        kind === "payment"
          ? source.payments.find((value) => matches(value, filter))
          : source[kind];
      return matches(row, filter) ? clone(row) : null;
    },
  };
}
function update(
  kind: "attempt" | "order",
  filter: Row,
  change: Update,
  options?: { session?: Session },
) {
  const row = (options?.session?.draft ?? db)[kind];
  if (!matches(row, filter)) return { matchedCount: 0 };
  Object.assign(row, clone(change.$set ?? {}));
  for (const [key, value] of Object.entries(change.$inc ?? {}))
    row[key] = Number(row[key] ?? 0) + value;
  for (const key of Object.keys(change.$unset ?? {})) delete row[key];
  return { matchedCount: 1 };
}

interface HttpResult {
  status: number;
  body?: unknown;
  location?: string;
  headers: Record<string, string>;
}
// Real Express form parsing over an in-memory stream; no socket or DB access.
async function post(
  kind: string,
  body: Record<string, string> = { tran_id: tranId, val_id: "val-1" },
  raw?: string,
): Promise<HttpResult> {
  const encoded = raw ?? new URLSearchParams(body).toString();
  const req = Readable.from([Buffer.from(encoded)]) as unknown as Request;
  Object.assign(req, {
    method: "POST",
    url: `/${kind}`,
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "content-length": String(Buffer.byteLength(encoded)),
    },
  });
  const headers: Record<string, string> = {};
  let status = 200;
  return new Promise((resolve, reject) => {
    const res = {
      locals: {},
      setHeader(key: string, value: string) {
        headers[key] = value;
      },
      status(value: number) {
        status = value;
        return this;
      },
      json(body: unknown) {
        resolve({ status, body, headers });
        return this;
      },
      redirect(code: number, location: string) {
        resolve({ status: code, location, headers });
        return this;
      },
    } as unknown as Response;
    callbackRouter(req, res, (error?: unknown) =>
      reject(error ?? new Error("Unhandled callback route")),
    );
  });
}

beforeEach(() => {
  config.CLIENT_URL = "https://client.example.com";
  db = {
    attempt: {
      _id: orderId,
      tranId,
      amount: 125.5,
      currency: "BDT",
      buyerEmail: "buyer@example.com",
      state: "ready",
      orderSnapshot: {
        batchId,
        operatorEmail: "farm@example.com",
        cropName: "Mango",
      },
    },
    order: {
      _id: orderId,
      buyerEmail: "buyer@example.com",
      batchId,
      status: "pending",
      paymentStatus: "unpaid",
      operatorEmail: "farm@example.com",
      cropName: "Mango",
    },
    payments: [],
  };
  sessions = [];
  queue = Promise.resolve();
  failCreate = false;
  vi.mocked(queryTransaction).mockReset().mockResolvedValue([terminal]);
  vi.mocked(settlePayment)
    .mockReset()
    .mockImplementation(async (transaction) => {
      db.attempt.settlementOutcome = "settled";
      db.attempt.state = "settled";
      return {
        orderId: String(orderId),
        tranId: transaction,
        outcome: "settled",
        reason: "fulfilled",
        duplicate: false,
      };
    });
  vi.spyOn(mongoose, "startSession").mockImplementation(async () => {
    const session: Session = {
      endSession: vi.fn().mockResolvedValue(undefined),
      async withTransaction(work) {
        const previous = queue;
        let unlock!: () => void;
        queue = new Promise<void>((resolve) => {
          unlock = resolve;
        });
        await previous;
        session.draft = clone(db);
        try {
          const result = await work();
          db = session.draft;
          return result;
        } finally {
          delete session.draft;
          unlock();
        }
      },
    };
    sessions.push(session);
    return session as never;
  });
  vi.spyOn(CheckoutAttempt, "findOne").mockImplementation(((filter: Row) =>
    find("attempt", filter)) as never);
  vi.spyOn(Payment, "findOne").mockImplementation(((filter: Row) =>
    find("payment", filter)) as never);
  vi.spyOn(Order, "findById").mockImplementation(((id: unknown) =>
    find("order", { _id: id })) as never);
  vi.spyOn(CheckoutAttempt, "updateOne").mockImplementation((async (
    filter: Row,
    change: Update,
    options?: { session?: Session },
  ) => update("attempt", filter, change, options)) as never);
  vi.spyOn(Order, "updateOne").mockImplementation((async (
    filter: Row,
    change: Update,
    options?: { session?: Session },
  ) => {
    expect(options?.session?.draft).toBeDefined();
    return update("order", filter, change, options);
  }) as never);
  vi.spyOn(Payment, "create").mockImplementation((async (
    rows: Row[],
    options: { session: Session },
  ) => {
    expect(options.session.draft).toBeDefined();
    if (failCreate) throw new Error("store_passwd=secret");
    options.session.draft!.payments.push(...clone(rows));
    return rows;
  }) as never);
});
afterEach(() => {
  for (const session of sessions)
    expect(session.endSession).toHaveBeenCalledOnce();
  vi.restoreAllMocks();
});

describe("public browser form callbacks", () => {
  it("settles success without JWT and redirects with only the stored order ID", async () => {
    const response = await post("success", {
      tran_id: tranId,
      val_id: "val-1",
      amount: "0.01",
      returnUrl: "https://evil.com",
      orderId: "attacker",
    });
    expect(response.status).toBe(303);
    expect(response.location).toBe(
      `https://client.example.com/payment/success?orderId=${orderId}`,
    );
    expect(settlePayment).toHaveBeenCalledWith(tranId, "val-1");
    expect(response.headers["Cache-Control"]).toBe("no-store");
  });

  it.each(["fail", "cancel"])(
    "queries provider before mutating %s callbacks",
    async (kind) => {
      const status = kind === "cancel" ? "CANCELLED" : "FAILED";
      vi.mocked(queryTransaction).mockResolvedValueOnce([
        { ...terminal, status },
      ]);
      const response = await post(kind, {
        tran_id: tranId,
        status,
        val_id: "",
      });
      expect(response.location).toBe(
        `https://client.example.com/payment/${kind}?orderId=${orderId}`,
      );
      expect(db.payments).toHaveLength(1);
      expect(db.payments[0]).toMatchObject({ status, tranId, amount: 125.5 });
      expect(db.order).toMatchObject({
        status: "failed",
        paymentStatus: "unpaid",
      });
      expect(
        vi.mocked(queryTransaction).mock.invocationCallOrder[0],
      ).toBeLessThan(vi.mocked(Payment.create).mock.invocationCallOrder[0]);
    },
  );

  it("follows verified failure rather than an untrusted cancel URL/status", async () => {
    const response = await post("cancel", {
      tran_id: tranId,
      status: "CANCELLED",
    });
    expect(response.location).toContain("/payment/fail?");
    expect(db.payments[0].status).toBe("FAILED");
  });

  it.each(["success", "fail", "cancel"])(
    "redirects malformed %s callbacks to pending without identifiers",
    async (kind) => {
      expect((await post(kind, { tran_id: "https://evil.com" })).location).toBe(
        "https://client.example.com/payment/pending",
      );
      expect(queryTransaction).not.toHaveBeenCalled();
    },
  );

  it("rejects duplicate form fields", async () => {
    const response = await post(
      "success",
      {},
      `tran_id=${tranId}&tran_id=forged&val_id=val-1`,
    );
    expect(response.location).toBe(
      "https://client.example.com/payment/pending",
    );
    expect(settlePayment).not.toHaveBeenCalled();
  });

  it("rejects oversized form bodies without exposing their contents", async () => {
    const response = await post(
      "ipn",
      {},
      `tran_id=${tranId}&secret=${"x".repeat(17000)}`,
    );
    expect(response).toMatchObject({
      status: 400,
      body: { success: false, message: "Invalid payment callback" },
    });
  });

  it("uses a provider validation ID when a fail callback queries as successful", async () => {
    vi.mocked(queryTransaction).mockResolvedValueOnce([
      { ...terminal, status: "VALID", valId: "provider-val" },
    ]);
    expect(
      (await post("fail", { tran_id: tranId, val_id: "forged" })).location,
    ).toContain("/payment/success?");
    expect(settlePayment).toHaveBeenCalledWith(tranId, "provider-val");
  });

  it.each([
    "refund_pending",
    "manual_review",
    "verification_mismatch",
    "verification_failed",
  ] as const)("never redirects %s to success", async (outcome) => {
    vi.mocked(settlePayment).mockResolvedValueOnce({
      orderId: String(orderId),
      tranId,
      outcome,
      reason: "risk_review",
      duplicate: false,
    });
    expect((await post("success")).location).toContain("/payment/pending?");
  });
});

describe("IPN acknowledgments and forgery", () => {
  it("returns a JSON acknowledgment for successful settlement", async () => {
    expect(await post("ipn")).toMatchObject({
      status: 200,
      body: {
        success: true,
        data: { orderId: String(orderId), outcome: "settled" },
      },
    });
  });

  it.each(["FAILED", "CANCELLED"] as const)(
    "verifies %s IPNs instead of trusting notification status",
    async (status) => {
      vi.mocked(queryTransaction).mockResolvedValueOnce([
        { ...terminal, status },
      ]);
      expect(await post("ipn", { tran_id: tranId, status })).toMatchObject({
        status: 200,
        body: {
          success: true,
          data: {
            orderId: String(orderId),
            outcome: status === "FAILED" ? "failed" : "cancelled",
          },
        },
      });
      expect(settlePayment).not.toHaveBeenCalled();
    },
  );

  it("returns 400 for malformed identifiers and 404 for unknown transactions", async () => {
    expect((await post("ipn", {})).status).toBe(400);
    expect(
      (await post("ipn", { tran_id: "unknown", val_id: "val-1" })).status,
    ).toBe(404);
    expect(db.payments).toEqual([]);
  });

  it.each([{ tranId: "different" }, { amount: 999 }, { currency: "USD" }])(
    "rejects mismatched provider identity %j",
    async (patch) => {
      vi.mocked(queryTransaction).mockResolvedValueOnce([
        { ...terminal, ...patch },
      ]);
      expect(
        (await post("ipn", { tran_id: tranId, status: "FAILED" })).status,
      ).toBe(422);
      expect(db.payments).toEqual([]);
      expect(db.order.status).toBe("pending");
    },
  );

  it("does not trust a forged failure while provider says pending", async () => {
    vi.mocked(queryTransaction).mockResolvedValueOnce([
      { ...terminal, status: "PENDING" },
    ]);
    const response = await post("ipn", {
      tran_id: tranId,
      status: "FAILED",
      amount: "1",
    });
    expect(response).toMatchObject({
      status: 503,
      body: { success: false, message: "Payment verification pending" },
    });
    expect(response.headers["Retry-After"]).toBe("30");
    expect(db.order.status).toBe("pending");
    expect(db.attempt).toMatchObject({
      callbackOutcome: "pending",
      callbackReason: "provider_pending",
    });
  });

  it.each([
    { rows: [] },
    {
      rows: [
        { ...terminal, status: "FAILED" },
        { ...terminal, status: "CANCELLED" },
      ],
    },
  ])("keeps absent/ambiguous query results pending", async ({ rows }) => {
    vi.mocked(queryTransaction).mockResolvedValueOnce(rows as never);
    expect(
      (await post("ipn", { tran_id: tranId, status: "FAILED" })).status,
    ).toBe(503);
    expect(db.payments).toEqual([]);
  });

  it("returns retryable failure when the query API is unavailable", async () => {
    vi.mocked(queryTransaction).mockRejectedValueOnce(
      new Error("store_passwd=secret"),
    );
    const response = await post("ipn", { tran_id: tranId, status: "FAILED" });
    expect(response.status).toBe(503);
    expect(JSON.stringify(response)).not.toContain("secret");
    expect(JSON.stringify(db)).not.toContain("secret");
  });

  it("returns retryable failure when settlement verification is unavailable", async () => {
    vi.mocked(settlePayment).mockResolvedValueOnce({
      orderId: String(orderId),
      tranId,
      outcome: "verification_failed",
      reason: "verification_unavailable",
      duplicate: false,
    });
    expect((await post("ipn")).status).toBe(503);
  });

  it("acknowledges durable manual review without claiming settlement", async () => {
    vi.mocked(settlePayment).mockResolvedValueOnce({
      orderId: String(orderId),
      tranId,
      outcome: "manual_review",
      reason: "risk_review",
      duplicate: false,
    });
    expect(await post("ipn")).toMatchObject({
      status: 200,
      body: { success: true, data: { outcome: "pending" } },
    });
  });

  it("rolls back failure records if the transaction cannot commit", async () => {
    failCreate = true;
    const before = clone(db);
    expect(
      (await post("ipn", { tran_id: tranId, status: "FAILED" })).status,
    ).toBe(503);
    expect(db).toEqual(before);
  });
});

describe("duplicates and out-of-order callbacks", () => {
  it("reconciles an existing verified failure while preserving one history record", async () => {
    db.payments.push({
      tranId,
      status: "FAILED",
      orderId,
      amount: 125.5,
      currency: "BDT",
      buyerEmail: "buyer@example.com",
    });
    expect((await post("fail")).location).toContain("/payment/fail?");
    expect(db.order.status).toBe("failed");
    expect(db.payments).toHaveLength(1);
    expect(Payment.create).not.toHaveBeenCalled();
  });
  it("saves duplicate and concurrent failures once", async () => {
    await Promise.all([post("fail"), post("fail"), post("fail")]);
    expect(db.payments).toHaveLength(1);
    expect(db.order.status).toBe("failed");
  });

  it("preserves an already-paid order on verified failure", async () => {
    Object.assign(db.order, { status: "confirmed", paymentStatus: "paid" });
    await post("fail");
    expect(db.order).toMatchObject({
      status: "confirmed",
      paymentStatus: "paid",
    });
  });

  it("preserves an existing VALID receipt", async () => {
    db.payments.push({
      tranId,
      status: "VALID",
      orderId,
      amount: 125.5,
      currency: "BDT",
      buyerEmail: "buyer@example.com",
    });
    const original = clone(db.payments);
    expect((await post("fail")).location).toContain("/payment/pending?");
    expect(db.payments).toEqual(original);
    expect(db.order.status).toBe("pending");
  });

  it("ignores a late failure after committed settlement", async () => {
    await post("success");
    expect((await post("fail")).location).toContain("/payment/success?");
    expect(queryTransaction).not.toHaveBeenCalled();
    expect(db.payments).toEqual([]);
  });

  it("allows successful settlement after an uncertain early failure notification", async () => {
    vi.mocked(queryTransaction).mockResolvedValueOnce([
      { ...terminal, status: "PENDING" },
    ]);
    expect((await post("fail")).location).toContain("/payment/pending?");
    expect((await post("success")).location).toContain("/payment/success?");
    expect(db.payments).toEqual([]);
  });

  it("leaves a verified terminal failure intact when later success requires review", async () => {
    await post("fail");
    vi.mocked(settlePayment).mockResolvedValueOnce({
      orderId: String(orderId),
      tranId,
      outcome: "manual_review",
      reason: "terminal_payment_conflict",
      duplicate: false,
    });
    expect((await post("success")).location).toContain("/payment/pending?");
    expect(db.payments).toHaveLength(1);
    expect(db.payments[0].status).toBe("FAILED");
    expect(db.order.status).toBe("failed");
  });
});

describe("redirect and logging boundaries", () => {
  it("strips configured query/fragment and rejects unsafe order IDs", () => {
    config.CLIENT_URL = "https://client.example.com/app?secret=x#fragment";
    expect(paymentRedirectUrl("pending", "https://evil.com")).toBe(
      "https://client.example.com/app/payment/pending",
    );
  });

  it.each(["javascript:alert(1)", "https://user:secret@client.example.com"])(
    "rejects unsafe client redirect configuration",
    (url) => {
      config.CLIENT_URL = url;
      expect(() => paymentRedirectUrl("success", String(orderId))).toThrow();
    },
  );

  it("excludes callback URLs, including query secrets, from automatic logs", () => {
    for (const kind of ["success", "fail", "cancel", "ipn"])
      expect(isPaymentCallbackUrl(`/api/payments/${kind}/?secret=x`)).toBe(
        true,
      );
    expect(isPaymentCallbackUrl("/api/payments/init")).toBe(false);
  });
});
