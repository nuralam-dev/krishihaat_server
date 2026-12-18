import mongoose from "mongoose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../config/env.js", () => ({ env: {} }));
vi.mock("./payment.gateway.js", async (original) => ({
  ...(await original<typeof import("./payment.gateway.js")>()),
  validatePayment: vi.fn(),
}));

import { Batch } from "../batch/batch.model.js";
import { Order } from "../order/order.model.js";
import { CheckoutAttempt } from "./checkout-attempt.model.js";
import { Payment } from "./payment.model.js";
import { validatePayment } from "./payment.gateway.js";
import type Stripe from "stripe";
import { processStripeEvent } from "./stripe-settlement.service.js";

type Row = Record<string, unknown>;
type Collection = "attempts" | "orders" | "batches" | "payments";
type Database = Record<Collection, Row[]>;
type Filter = Record<string, unknown>;
interface Update {
  $set?: Row;
  $inc?: Record<string, number>;
  $unset?: Row;
}
interface MemorySession {
  draft?: Database;
  endSession: ReturnType<typeof vi.fn>;
  withTransaction: (work: () => Promise<unknown>) => Promise<unknown>;
}
interface Options {
  session?: MemorySession;
}

const orderId = new mongoose.Types.ObjectId("507f1f77bcf86cd799439011");
const batchId = new mongoose.Types.ObjectId("507f1f77bcf86cd799439012");
const tranId = "pi_test1";
const sessionId = "cs_test_1";
const attemptId = "attempt-1";
const valId = "validation-1";
const verified = {
  status: "VALID" as const,
  valId,
  tranId,
  amount: 125.5,
  currency: "BDT" as const,
  bankTranId: "bank-1",
  cardType: "VISA",
  riskLevel: 0 as const,
};
let db: Database;
let transactionQueue: Promise<void>;
let retryTransaction: boolean;
let failAt: string | undefined;
let sessions: MemorySession[];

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

function equal(a: unknown, b: unknown): boolean {
  if (
    a instanceof mongoose.Types.ObjectId ||
    b instanceof mongoose.Types.ObjectId
  )
    return String(a) === String(b);
  return a === b;
}

function matches(row: Row, filter: Filter): boolean {
  return Object.entries(filter).every(([key, expected]) => {
    const actual = row[key];
    if (
      expected &&
      typeof expected === "object" &&
      !(expected instanceof Date) &&
      !(expected instanceof mongoose.Types.ObjectId)
    ) {
      const condition = expected as {
        $nin?: unknown[];
        $gte?: number;
        $gt?: Date;
      };
      if (condition.$nin)
        return !condition.$nin.some((value) => equal(actual, value));
      if (condition.$gte !== undefined)
        return typeof actual === "number" && actual >= condition.$gte;
      if (condition.$gt)
        return actual instanceof Date && actual > condition.$gt;
    }
    return equal(actual, expected);
  });
}

function query(collection: Collection, filter: Filter) {
  let session: MemorySession | undefined;
  return {
    session(value: MemorySession) {
      session = value;
      return this;
    },
    lean: async () =>
      clone(
        (session?.draft ?? db)[collection].find((row) =>
          matches(row, filter),
        ) ?? null,
      ),
  };
}

function update(
  collection: Collection,
  filter: Filter,
  change: Update,
  options?: Options,
) {
  if (
    (collection === "batches" && failAt === "stock") ||
    (collection === "orders" && failAt === "order") ||
    (collection === "payments" && failAt === "receipt") ||
    (collection === "attempts" &&
      change.$set?.settlementOutcome &&
      failAt === "outcome")
  ) {
    throw new Error("private driver failure");
  }
  if (collection !== "attempts") expect(options?.session?.draft).toBeDefined();
  const row = (options?.session?.draft ?? db)[collection].find((entry) =>
    matches(entry, filter),
  );
  if (!row) return { matchedCount: 0 };
  Object.assign(row, clone(change.$set ?? {}));
  for (const [key, amount] of Object.entries(change.$inc ?? {}))
    row[key] = Number(row[key] ?? 0) + amount;
  for (const key of Object.keys(change.$unset ?? {})) delete row[key];
  return { matchedCount: 1 };
}

beforeEach(() => {
  db = {
    attempts: [
      {
        _id: orderId,
        tranId: attemptId,
        provider: "stripe",
        sessionId,
        attemptId,
        paymentIntentId: tranId,
        amount: verified.amount,
        buyerEmail: "buyer@example.com",
        currency: "BDT",
        state: "ready",
        settlementVersion: 0,
        orderSnapshot: {
          batchId,
          operatorEmail: "farm@example.com",
          cropName: "Mango",
        },
      },
    ],
    orders: [
      {
        _id: orderId,
        batchId,
        totalAmount: verified.amount,
        quantityKg: 5,
        buyerEmail: "buyer@example.com",
        operatorEmail: "farm@example.com",
        cropName: "Mango",
        status: "pending",
        paymentStatus: "unpaid",
      },
    ],
    batches: [
      {
        _id: batchId,
        status: "open",
        harvestDate: new Date(Date.now() + 86_400_000),
        availableKg: 10,
      },
    ],
    payments: [],
  };
  transactionQueue = Promise.resolve();
  retryTransaction = false;
  failAt = undefined;
  sessions = [];
  vi.mocked(validatePayment).mockReset().mockResolvedValue(verified);
  // Copy-on-write transactions model commit/abort. A mutex models the retry
  // after competing writes to the same checkout claim; no real DB is used.
  vi.spyOn(mongoose, "startSession").mockImplementation(async () => {
    const session: MemorySession = {
      endSession: vi.fn().mockResolvedValue(undefined),
      async withTransaction(work) {
        const previous = transactionQueue;
        let unlock!: () => void;
        transactionQueue = new Promise<void>((resolve) => {
          unlock = resolve;
        });
        await previous;
        try {
          session.draft = clone(db);
          let result = await work();
          if (retryTransaction) {
            retryTransaction = false;
            session.draft = clone(db);
            result = await work();
          }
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
  vi.spyOn(CheckoutAttempt, "findOne").mockImplementation(((filter: Filter) =>
    query("attempts", filter)) as never);
  vi.spyOn(Payment, "findOne").mockImplementation(((filter: Filter) =>
    query("payments", filter)) as never);
  vi.spyOn(Order, "findById").mockImplementation(((id: unknown) =>
    query("orders", { _id: id })) as never);
  for (const [model, collection] of [
    [CheckoutAttempt, "attempts"],
    [Order, "orders"],
    [Batch, "batches"],
    [Payment, "payments"],
  ] as const) {
    vi.spyOn(model, "updateOne").mockImplementation((async (
      filter: Filter,
      change: Update,
      options?: Options,
    ) => update(collection, filter, change, options)) as never);
  }
  vi.spyOn(Payment, "create").mockImplementation((async (
    rows: Row[],
    options: Options,
  ) => {
    expect(options.session?.draft).toBeDefined();
    if (failAt === "create") throw new Error("private driver failure");
    const payments = options.session!.draft!.payments;
    for (const row of rows) {
      if (payments.some((existing) => existing.tranId === row.tranId))
        throw new Error("duplicate transaction");
      payments.push(clone(row));
    }
    return rows;
  }) as never);
});

afterEach(() => {
  for (const session of sessions)
    expect(session.endSession).toHaveBeenCalledOnce();
  vi.restoreAllMocks();
});

function event(
  patch: Row = {},
  type = "checkout.session.completed",
): Stripe.Event {
  return {
    id: "evt_test1",
    type,
    livemode: false,
    data: {
      object: {
        id: sessionId,
        object: "checkout.session",
        mode: "payment",
        livemode: false,
        payment_status: "paid",
        payment_intent: tranId,
        currency: "bdt",
        amount_total: 12550,
        metadata: { orderId: String(orderId), attemptId },
        ...patch,
      },
    },
  } as unknown as Stripe.Event;
}

describe("Stripe atomic settlement", () => {
  it("records a Stripe receipt without valId and fulfills exactly once", async () => {
    expect(await processStripeEvent(event())).toEqual({ outcome: "settled" });
    expect(db.payments[0]).toMatchObject({
      provider: "stripe",
      tranId,
      amount: 125.5,
      currency: "BDT",
      status: "VALID",
      settlementOutcome: "settled",
    });
    expect(db.payments[0]).not.toHaveProperty("valId");
    expect(db.orders[0]).toMatchObject({
      status: "confirmed",
      paymentStatus: "paid",
    });
    expect(db.batches[0].availableKg).toBe(5);
    expect(validatePayment).not.toHaveBeenCalled();
  });
  it.each([
    { amount_total: 12551 },
    { amount_total: 12550.1 },
    { currency: "usd" },
    { payment_intent: "pi_wrong" },
    { payment_intent: null },
    { metadata: { orderId: String(orderId), attemptId: "wrong" } },
    { metadata: { orderId: "wrong", attemptId } },
    { mode: "subscription" },
  ])("holds mismatched evidence for review %j", async (patch) => {
    expect(await processStripeEvent(event(patch))).toEqual({
      outcome: "manual_review",
    });
    expect(db.orders[0].paymentStatus).toBe("unpaid");
    expect(db.batches[0].availableKg).toBe(10);
    expect(db.payments).toEqual([]);
  });
  it("does not trust metadata to locate a session", async () => {
    const before = clone(db);
    await expect(
      processStripeEvent(event({ id: "cs_unknown" })),
    ).rejects.toMatchObject({ status: 503 });
    expect(db).toEqual(before);
  });
  it("binds a previously null payment intent from a signed matching session", async () => {
    delete db.attempts[0].paymentIntentId;
    await processStripeEvent(event());
    expect(db.attempts[0].paymentIntentId).toBe(tranId);
  });
  it("holds provider conflicts without fulfilling", async () => {
    db.attempts[0].provider = "sslcommerz";
    expect(await processStripeEvent(event())).toEqual({
      outcome: "manual_review",
    });
    expect(db.attempts[0].settlementReason).toBe("provider_conflict");
    expect(db.batches[0].availableKg).toBe(10);
  });
  it("holds a conflicting legacy receipt for the order", async () => {
    db.payments.push({ tranId: "legacy", orderId, status: "VALID" });
    expect(await processStripeEvent(event())).toEqual({
      outcome: "manual_review",
    });
    expect(db.batches[0].availableKg).toBe(10);
    expect(db.payments).toHaveLength(1);
  });
  it("handles repeated and concurrent deliveries without duplicate fulfillment", async () => {
    await Promise.all([
      processStripeEvent(event()),
      processStripeEvent(event()),
      processStripeEvent(event()),
    ]);
    const before = clone(db);
    await processStripeEvent(event());
    expect(db).toEqual(before);
    expect(db.payments).toHaveLength(1);
    expect(db.batches[0].availableKg).toBe(5);
    expect(db.attempts[0].settlementVersion).toBe(1);
  });
  it("retries a transaction without duplicating writes", async () => {
    retryTransaction = true;
    await processStripeEvent(event());
    expect(db.payments).toHaveLength(1);
    expect(db.batches[0].availableKg).toBe(5);
  });
  it("never oversells across competing paid orders", async () => {
    const secondId = new mongoose.Types.ObjectId();
    db.orders.push({ ...clone(db.orders[0]), _id: secondId });
    db.attempts.push({
      ...clone(db.attempts[0]),
      _id: secondId,
      sessionId: "cs_second",
      paymentIntentId: "pi_second",
      attemptId: "attempt-2",
      tranId: "attempt-2",
    });
    db.batches[0].availableKg = 5;
    const results = await Promise.all([
      processStripeEvent(event()),
      processStripeEvent(
        event({
          id: "cs_second",
          payment_intent: "pi_second",
          metadata: { orderId: String(secondId), attemptId: "attempt-2" },
        }),
      ),
    ]);
    expect(results.map((x) => x.outcome).sort()).toEqual([
      "refund_pending",
      "settled",
    ]);
    expect(db.payments).toHaveLength(2);
    expect(db.batches[0].availableKg).toBe(0);
  });
  it.each([
    { availableKg: 4 },
    { availableKg: 0 },
    { status: "cancelled" },
    { harvestDate: new Date(0) },
  ])("records refund obligation for unavailable stock %j", async (patch) => {
    Object.assign(db.batches[0], patch);
    const stock = db.batches[0].availableKg;
    expect(await processStripeEvent(event())).toEqual({
      outcome: "refund_pending",
    });
    expect(db.orders[0]).toMatchObject({
      status: "pending",
      paymentStatus: "refund_pending",
    });
    expect(db.payments[0].settlementOutcome).toBe("refund_pending");
    expect(db.batches[0].availableKg).toBe(stock);
  });
  it.each([
    "checkout.session.async_payment_failed",
    "checkout.session.expired",
  ])("does not fulfill or downgrade an order for %s", async (type) => {
    const order = clone(db.orders);
    await processStripeEvent(event({ payment_status: "unpaid" }, type));
    expect(db.orders).toEqual(order);
    expect(db.payments).toEqual([]);
    expect(db.batches[0].availableKg).toBe(10);
    await processStripeEvent(
      event({}, "checkout.session.async_payment_succeeded"),
    );
    const settled = clone(db);
    await processStripeEvent(event({ payment_status: "unpaid" }, type));
    expect(db).toEqual(settled);
    expect(db.batches[0].availableKg).toBe(5);
  });
  it("ignores unpaid completion and unsupported event types", async () => {
    const before = clone(db);
    expect(
      await processStripeEvent(event({ payment_status: "unpaid" })),
    ).toEqual({ outcome: "ignored" });
    await processStripeEvent(event({}, "payment_intent.created"));
    expect(db).toEqual(before);
    expect(sessions).toHaveLength(0);
  });
  it("rejects live events", async () => {
    await expect(
      processStripeEvent({ ...event(), livemode: true }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      processStripeEvent(event({ livemode: true })),
    ).rejects.toMatchObject({ status: 400 });
    expect(sessions).toHaveLength(0);
  });
  it.each(["create", "order", "stock", "receipt", "outcome"])(
    "rolls back %s failure",
    async (stage) => {
      failAt = stage;
      const before = clone(db);
      await expect(processStripeEvent(event())).rejects.toMatchObject({
        status: 503,
      });
      expect(db).toEqual(before);
      failAt = undefined;
      expect(await processStripeEvent(event())).toEqual({ outcome: "settled" });
    },
  );
  it("keeps already paid order state and records a separate refund obligation", async () => {
    Object.assign(db.orders[0], { status: "delivered", paymentStatus: "paid" });
    const before = clone(db.orders);
    expect(await processStripeEvent(event())).toEqual({
      outcome: "refund_pending",
    });
    expect(db.orders).toEqual(before);
    expect(db.batches[0].availableKg).toBe(10);
  });
});

describe("provider-aware receipt validation", () => {
  function receipt() {
    return {
      orderId,
      batchId,
      tranId,
      provider: "stripe",
      amount: 125.5,
      currency: "BDT",
      status: "VALID",
      buyerEmail: "buyer@example.com",
      operatorEmail: "farm@example.com",
      cropName: "Mango",
      createdAt: new Date(),
    };
  }
  it("accepts Stripe without a fabricated SSLCommerz validation id", () => {
    expect(new Payment(receipt()).validateSync()).toBeUndefined();
  });
  it("retains the validation id requirement for legacy and SSLCommerz VALID receipts", () => {
    for (const provider of [undefined, "sslcommerz"])
      expect(
        new Payment({ ...receipt(), provider }).validateSync()?.errors,
      ).toHaveProperty("valId");
  });
  it("requires Stripe transaction ids to identify a payment intent", () => {
    expect(
      new Payment({ ...receipt(), tranId: "cs_wrong" }).validateSync()?.errors,
    ).toHaveProperty("tranId");
  });
});
