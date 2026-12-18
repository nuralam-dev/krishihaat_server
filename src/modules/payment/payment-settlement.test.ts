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
import { PaymentGatewayError, validatePayment } from "./payment.gateway.js";
import { settlePayment } from "./payment-settlement.service.js";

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
const tranId = "checkout-1";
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
        tranId,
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

describe("verified settlement", () => {
  it.each(["VALID", "VALIDATED"] as const)(
    "settles %s exactly once using stored metadata",
    async (status) => {
      vi.mocked(validatePayment).mockResolvedValueOnce({ ...verified, status });
      expect(await settlePayment(tranId, valId)).toEqual({
        orderId: String(orderId),
        tranId,
        outcome: "settled",
        reason: "fulfilled",
        duplicate: false,
      });
      expect(validatePayment).toHaveBeenCalledWith(valId);
      expect(db.orders[0]).toMatchObject({
        status: "confirmed",
        paymentStatus: "paid",
      });
      expect(db.batches[0].availableKg).toBe(5);
      expect(db.payments).toHaveLength(1);
      expect(db.payments[0]).toMatchObject({
        orderId,
        batchId,
        tranId,
        valId,
        amount: 125.5,
        currency: "BDT",
        status: "VALID",
        buyerEmail: "buyer@example.com",
        operatorEmail: "farm@example.com",
        cropName: "Mango",
        settlementOutcome: "settled",
        settlementReason: "fulfilled",
      });
      expect(db.attempts[0]).toMatchObject({
        state: "settled",
        settlementOutcome: "settled",
        settlementVersion: 1,
        verifiedPayment: {
          valId,
          amount: 125.5,
          bankTranId: "bank-1",
          riskLevel: 0,
        },
      });
      expect(
        vi.mocked(Payment.create).mock.invocationCallOrder[0],
      ).toBeLessThan(vi.mocked(Order.updateOne).mock.invocationCallOrder[0]);
      expect(
        vi.mocked(Order.updateOne).mock.invocationCallOrder[0],
      ).toBeLessThan(vi.mocked(Batch.updateOne).mock.invocationCallOrder[0]);
    },
  );

  it("rejects unknown checkout IDs before gateway verification", async () => {
    await expect(settlePayment("unknown", valId)).rejects.toMatchObject({
      status: 404,
    });
    expect(validatePayment).not.toHaveBeenCalled();
  });

  it.each([
    ["", valId],
    [tranId, ""],
    ["x".repeat(31), valId],
  ])("validates identifier input", async (transaction, validation) => {
    await expect(settlePayment(transaction, validation)).rejects.toMatchObject({
      status: 400,
    });
    expect(validatePayment).not.toHaveBeenCalled();
  });

  it.each([
    [{ tranId: "different" }, "transaction_mismatch"],
    [{ valId: "different" }, "validation_mismatch"],
    [{ currency: "USD" }, "currency_mismatch"],
    [{ amount: 125.51 }, "amount_mismatch"],
    [{ amount: 125.5000001 }, "amount_mismatch"],
    [{ status: "FAILED" }, "invalid_verification"],
    [{ riskLevel: 9 }, "invalid_verification"],
  ])(
    "holds verification mismatch %j without touching money or stock",
    async (patch, reason) => {
      vi.mocked(validatePayment).mockResolvedValueOnce({
        ...verified,
        ...patch,
      } as never);
      const beforeOrder = clone(db.orders);
      expect(await settlePayment(tranId, valId)).toMatchObject({
        outcome: "verification_mismatch",
        reason,
      });
      expect(db.orders).toEqual(beforeOrder);
      expect(db.batches[0].availableKg).toBe(10);
      expect(db.payments).toEqual([]);
      expect(db.attempts[0]).toMatchObject({
        state: "review",
        settlementReason: reason,
      });
    },
  );

  it("does not accept extra callback-supplied amount/status arguments as evidence", async () => {
    // JavaScript callers may pass arbitrary extra arguments; the service uses
    // only its two declared identifiers and the server-side verification result.
    vi.mocked(validatePayment).mockResolvedValueOnce({
      ...verified,
      amount: 999,
    });
    const call = settlePayment as (
      ...args: unknown[]
    ) => ReturnType<typeof settlePayment>;
    expect(
      await call(tranId, valId, { amount: 125.5, status: "VALID" }),
    ).toMatchObject({ outcome: "verification_mismatch" });
    expect(db.payments).toEqual([]);
  });

  it("can settle a valid callback after an earlier rejected verification", async () => {
    vi.mocked(validatePayment).mockResolvedValueOnce({
      ...verified,
      amount: 999,
    });
    await settlePayment(tranId, valId);
    expect(await settlePayment(tranId, valId)).toMatchObject({
      outcome: "settled",
    });
    expect(db.batches[0].availableKg).toBe(5);
  });

  it("persists sanitized provider failure reasons only", async () => {
    vi.mocked(validatePayment).mockRejectedValueOnce(
      new Error("password=private-secret"),
    );
    expect(await settlePayment(tranId, valId)).toMatchObject({
      outcome: "verification_failed",
      reason: "verification_unavailable",
    });
    expect(JSON.stringify(db)).not.toContain("private-secret");
    expect(db.payments).toEqual([]);
  });

  it("records a provider rejection without treating it as paid", async () => {
    vi.mocked(validatePayment).mockRejectedValueOnce(
      new PaymentGatewayError("PROVIDER_REJECTED"),
    );
    expect(await settlePayment(tranId, valId)).toMatchObject({
      outcome: "verification_failed",
      reason: "verification_rejected",
    });
    expect(db.orders[0].paymentStatus).toBe("unpaid");
  });
});

describe("idempotence and concurrency", () => {
  it("returns a duplicate result without reapplying payment or stock writes", async () => {
    await settlePayment(tranId, valId);
    const before = clone(db);
    expect(await settlePayment(tranId, valId)).toMatchObject({
      outcome: "settled",
      duplicate: true,
    });
    expect(db).toEqual(before);
    expect(Payment.create).toHaveBeenCalledTimes(1);
  });

  it("settles concurrent callbacks for one checkout once", async () => {
    const results = await Promise.all([
      settlePayment(tranId, valId),
      settlePayment(tranId, valId),
      settlePayment(tranId, valId),
    ]);
    expect(results.filter((entry) => !entry.duplicate)).toHaveLength(1);
    expect(db.payments).toHaveLength(1);
    expect(db.batches[0].availableKg).toBe(5);
    expect(db.attempts[0].settlementVersion).toBe(1);
  });

  it("retries transactional work without repeating the gateway validation", async () => {
    retryTransaction = true;
    await settlePayment(tranId, valId);
    expect(validatePayment).toHaveBeenCalledTimes(1);
    expect(db.payments).toHaveLength(1);
    expect(db.batches[0].availableKg).toBe(5);
  });

  it("never oversells when two paid orders compete for the last stock", async () => {
    const secondId = new mongoose.Types.ObjectId();
    db.orders.push({ ...clone(db.orders[0]), _id: secondId });
    db.attempts.push({
      ...clone(db.attempts[0]),
      _id: secondId,
      tranId: "checkout-2",
    });
    db.batches[0].availableKg = 5;
    vi.mocked(validatePayment).mockImplementation(async (validation) => ({
      ...verified,
      valId: validation,
      tranId: validation === valId ? tranId : "checkout-2",
    }));
    const results = await Promise.all([
      settlePayment(tranId, valId),
      settlePayment("checkout-2", "validation-2"),
    ]);
    expect(results.map((entry) => entry.outcome).sort()).toEqual([
      "refund_pending",
      "settled",
    ]);
    expect(db.payments).toHaveLength(2);
    expect(db.batches[0].availableKg).toBe(0);
    expect(
      db.orders.filter((order) => order.paymentStatus === "paid"),
    ).toHaveLength(1);
  });

  it("never downgrades a committed result after an invalid later callback", async () => {
    await settlePayment(tranId, valId);
    const before = clone(db);
    vi.mocked(validatePayment).mockResolvedValueOnce({
      ...verified,
      amount: 999,
    });
    await settlePayment(tranId, valId);
    expect(db).toEqual(before);
  });
});

describe("refund obligations and manual review", () => {
  it.each([
    { availableKg: 4 },
    { status: "cancelled" },
    { status: "dispatched" },
    { harvestDate: new Date(0) },
  ])(
    "records verified unfulfillable payment without reducing stock %j",
    async (patch) => {
      Object.assign(db.batches[0], patch);
      const beforeStock = db.batches[0].availableKg;
      expect(await settlePayment(tranId, valId)).toMatchObject({
        outcome: "refund_pending",
        reason: "batch_unavailable",
      });
      expect(db.orders[0]).toMatchObject({
        status: "pending",
        paymentStatus: "refund_pending",
      });
      expect(db.batches[0].availableKg).toBe(beforeStock);
      expect(db.payments[0]).toMatchObject({
        status: "VALID",
        settlementOutcome: "refund_pending",
      });
      expect(await settlePayment(tranId, valId)).toMatchObject({
        outcome: "refund_pending",
        duplicate: true,
      });
      expect(db.payments).toHaveLength(1);
    },
  );

  it("handles a missing batch as a refund obligation", async () => {
    db.batches = [];
    expect(await settlePayment(tranId, valId)).toMatchObject({
      outcome: "refund_pending",
    });
    expect(db.orders[0].paymentStatus).toBe("refund_pending");
  });

  it.each(["cancelled", "failed", "delivered", "dispatched"])(
    "preserves terminal order state %s",
    async (status) => {
      db.orders[0].status = status;
      expect(await settlePayment(tranId, valId)).toMatchObject({
        outcome: "refund_pending",
      });
      expect(db.orders[0]).toMatchObject({
        status,
        paymentStatus: "refund_pending",
      });
      expect(Batch.updateOne).not.toHaveBeenCalled();
    },
  );

  it("preserves an already-paid order while recording a separate refund obligation", async () => {
    Object.assign(db.orders[0], { status: "delivered", paymentStatus: "paid" });
    const originalOrder = clone(db.orders[0]);
    expect(await settlePayment(tranId, valId)).toMatchObject({
      outcome: "refund_pending",
      reason: "order_already_paid",
    });
    expect(db.orders[0]).toEqual(originalOrder);
    expect(db.payments[0].settlementOutcome).toBe("refund_pending");
    expect(Batch.updateOne).not.toHaveBeenCalled();
  });

  it("does not claim an existing refund obligation has completed", async () => {
    Object.assign(db.orders[0], {
      status: "cancelled",
      paymentStatus: "refund_pending",
    });
    expect(await settlePayment(tranId, valId)).toMatchObject({
      outcome: "refund_pending",
    });
    expect(db.orders[0].paymentStatus).toBe("refund_pending");
  });

  it("records a refund obligation when the stored order amount changed", async () => {
    db.orders[0].totalAmount = 200;
    expect(await settlePayment(tranId, valId)).toMatchObject({
      outcome: "refund_pending",
      reason: "order_changed",
    });
    expect(db.payments[0].amount).toBe(125.5);
    expect(Batch.updateOne).not.toHaveBeenCalled();
  });

  it("records a verified receipt from the attempt snapshot when the order was removed", async () => {
    db.orders = [];
    expect(await settlePayment(tranId, valId)).toMatchObject({
      outcome: "refund_pending",
      reason: "order_missing",
    });
    expect(db.payments[0]).toMatchObject({ orderId, batchId, amount: 125.5 });
  });

  it("holds legacy missing-order attempts without fabricating receipt metadata", async () => {
    db.orders = [];
    delete db.attempts[0].orderSnapshot;
    expect(await settlePayment(tranId, valId)).toMatchObject({
      outcome: "manual_review",
      reason: "order_missing",
    });
    expect(db.attempts[0].verifiedPayment).toMatchObject({
      valId,
      amount: 125.5,
    });
    expect(db.payments).toEqual([]);
  });

  it("holds risky money evidence without confirming orders or reducing stock", async () => {
    vi.mocked(validatePayment).mockResolvedValueOnce({
      ...verified,
      riskLevel: 1,
    });
    expect(await settlePayment(tranId, valId)).toMatchObject({
      outcome: "manual_review",
      reason: "risk_review",
    });
    expect(db.orders[0]).toMatchObject({
      status: "pending",
      paymentStatus: "unpaid",
    });
    expect(db.batches[0].availableKg).toBe(10);
    expect(db.payments).toEqual([]);
    expect(db.attempts[0]).toMatchObject({
      state: "review",
      verifiedPayment: { riskLevel: 1 },
    });
    // Later callbacks cannot silently clear a manual review hold.
    expect(await settlePayment(tranId, valId)).toMatchObject({
      outcome: "manual_review",
      duplicate: true,
    });
  });

  it.each(["FAILED", "CANCELLED", "VALID"])(
    "preserves legacy terminal payment history %s",
    async (status) => {
      db.payments.push({ tranId, status });
      const before = clone(db.payments);
      expect(await settlePayment(tranId, valId)).toMatchObject({
        outcome: "manual_review",
      });
      expect(db.payments).toEqual(before);
      expect(db.orders[0].paymentStatus).toBe("unpaid");
    },
  );

  it("reconciles an existing completed receipt without applying stock again", async () => {
    db.payments.push({
      tranId,
      valId,
      orderId,
      status: "VALID",
      amount: 125.5,
      currency: "BDT",
      buyerEmail: "buyer@example.com",
      settlementOutcome: "settled",
      settlementReason: "fulfilled",
    });
    Object.assign(db.orders[0], { status: "confirmed", paymentStatus: "paid" });
    expect(await settlePayment(tranId, valId)).toMatchObject({
      outcome: "settled",
      duplicate: true,
    });
    expect(Batch.updateOne).not.toHaveBeenCalled();
    expect(Payment.create).not.toHaveBeenCalled();
  });
});

describe("atomic rollback", () => {
  it.each(["create", "order", "stock", "receipt", "outcome"])(
    "rolls back every mutation when %s fails",
    async (stage) => {
      const before = clone(db);
      failAt = stage;
      const failure = await settlePayment(tranId, valId).catch(
        (error: unknown) => error,
      );
      expect(failure).toMatchObject({ status: 503 });
      expect(String(failure)).not.toContain("private driver failure");
      expect(db).toEqual(before);
      failAt = undefined;
      expect(await settlePayment(tranId, valId)).toMatchObject({
        outcome: "settled",
        duplicate: false,
      });
      expect(db.payments).toHaveLength(1);
      expect(db.batches[0].availableKg).toBe(5);
    },
  );
});
