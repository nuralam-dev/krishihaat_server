import type { Request, RequestHandler, Response } from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { usersCountMock, usersAggregateMock } = vi.hoisted(() => ({
  usersCountMock: vi.fn(),
  usersAggregateMock: vi.fn(),
}));

vi.mock("../../config/env.js", () => ({ env: {} }));
vi.mock("../../config/database.js", () => ({
  db: {
    collection: vi.fn(() => ({
      countDocuments: usersCountMock,
      aggregate: usersAggregateMock,
    })),
  },
}));
vi.mock("../../middlewares/requireAuth.js", () => ({
  requireAuth: ((req, res, next) => {
    const role = req.headers.authorization;
    if (!role) {
      res
        .status(401)
        .json({ success: false, message: "Authentication required" });
      return;
    }
    if (role !== "admin" && role !== "operator" && role !== "user") {
      res
        .status(401)
        .json({ success: false, message: "Invalid or expired token" });
      return;
    }
    req.user = {
      id: "admin-id",
      email: "admin@example.com",
      role: role === "admin" || role === "operator" ? role : "user",
      isVerified: true,
    };
    next();
  }) satisfies RequestHandler,
}));

import { Batch } from "../batch/batch.model.js";
import { Payment } from "../payment/payment.model.js";
import adminRouter from "./admin.route.js";

type Row = Record<string, unknown>;

interface CallResult {
  status: number;
  // Response bodies differ per endpoint; each assertion pins the exact shape.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
}

async function get(
  path: string,
  query: Row = {},
  auth = "admin",
): Promise<CallResult> {
  return new Promise<CallResult>((resolve, reject) => {
    let status = 200;
    const req = {
      method: "GET",
      url: path,
      headers: { authorization: auth || undefined },
      query,
      params: {},
    } as unknown as Request;
    const res = {
      locals: {},
      status(value: number) {
        status = value;
        return this;
      },
      json(body: unknown) {
        resolve({ status, body: JSON.parse(JSON.stringify(body)) });
        return this;
      },
    } as unknown as Response;
    adminRouter(req, res, (error?: unknown) => {
      if (error instanceof Error && "status" in error)
        resolve({
          status: Number((error as { status: number }).status),
          body: { success: false },
        });
      else reject(error ?? new Error("Unhandled admin route"));
    });
  });
}

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, value]) => row[key] === value);
}

const sort = vi.fn().mockReturnThis();
const skip = vi.fn().mockReturnThis();
const limit = vi.fn().mockReturnThis();

const batchProjection = {
  _id: 1,
  title: 1,
  cropName: 1,
  category: 1,
  image: 1,
  district: 1,
  harvestDate: 1,
  totalKg: 1,
  availableKg: 1,
  pricePerKg: 1,
  operatorName: 1,
  operatorEmail: 1,
  farmName: 1,
  status: 1,
  createdAt: 1,
};

const paymentProjection = {
  _id: 0,
  orderId: 1,
  tranId: 1,
  provider: 1,
  cardType: 1,
  buyerEmail: 1,
  operatorEmail: 1,
  cropName: 1,
  amount: 1,
  currency: 1,
  status: 1,
  createdAt: 1,
};

let batchRows: Row[];
let paymentRows: Row[];

function chain(rows: () => Row[]) {
  return (filter: Row, projection: Row) => ({
    sort,
    skip,
    limit,
    lean: async () =>
      rows()
        .filter((row) => matches(row, filter))
        .slice(skip.mock.lastCall![0], skip.mock.lastCall![0] + limit.mock.lastCall![0])
        .map((row) =>
          Object.fromEntries(
            Object.entries(row).filter(([key]) => projection[key] === 1),
          ),
        ),
  });
}

beforeEach(() => {
  batchRows = [
    { _id: "b3", title: "Cancelled batch", cropName: "Mango", category: "Fruit",
      image: "https://example.com/3.png", district: "Rajshahi",
      harvestDate: "2026-12-20T00:00:00.000Z", totalKg: 100, availableKg: 40,
      pricePerKg: 120, operatorName: "Operator", operatorEmail: "op@example.com",
      farmName: "Farm", status: "cancelled", createdAt: "2026-12-03T00:00:00.000Z" },
    { _id: "b2", title: "Sold out batch", cropName: "Lychee", category: "Fruit",
      image: "https://example.com/2.png", district: "Dhaka",
      harvestDate: "2026-12-15T00:00:00.000Z", totalKg: 50, availableKg: 0,
      pricePerKg: 90, operatorName: "Operator", operatorEmail: "op@example.com",
      farmName: "Farm", status: "open", createdAt: "2026-12-02T00:00:00.000Z" },
    { _id: "b1", title: "Open batch", cropName: "Mango", category: "Fruit",
      image: "https://example.com/1.png", district: "Rajshahi",
      harvestDate: "2026-12-25T00:00:00.000Z", totalKg: 80, availableKg: 80,
      pricePerKg: 110, operatorName: "Operator", operatorEmail: "other@example.com",
      farmName: "Farm", status: "open", createdAt: "2026-12-01T00:00:00.000Z" },
  ];
  paymentRows = [
    { _id: "p2", orderId: "o2", tranId: "pi_valid", provider: "stripe",
      cardType: "bKash", buyerEmail: "buyer@example.com",
      operatorEmail: "op@example.com", cropName: "Mango", amount: 900,
      currency: "BDT", status: "VALID", createdAt: "2026-12-02T00:00:00.000Z",
      valId: "secret-val", settlementOutcome: "settled" },
    { _id: "p1", orderId: "o1", tranId: "pi_failed", provider: "stripe",
      buyerEmail: "other@example.com", operatorEmail: "op@example.com",
      cropName: "Lychee", amount: 300, currency: "BDT", status: "FAILED",
      createdAt: "2026-12-01T00:00:00.000Z", raw: { password: "secret" } },
  ];
  sort.mockClear();
  skip.mockClear();
  limit.mockClear();
  usersCountMock.mockReset();
  usersAggregateMock.mockReset();

  vi.spyOn(Batch, "find").mockImplementation(chain(() => batchRows) as never);
  vi.spyOn(Batch, "countDocuments").mockImplementation(
    ((filter: Row) =>
      Promise.resolve(batchRows.filter((row) => matches(row, filter)).length)) as never,
  );
  vi.spyOn(Payment, "find").mockImplementation(chain(() => paymentRows) as never);
  vi.spyOn(Payment, "countDocuments").mockImplementation(
    ((filter: Row) =>
      Promise.resolve(paymentRows.filter((row) => matches(row, filter)).length)) as never,
  );
  vi.spyOn(Payment, "aggregate").mockResolvedValue([] as never);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("authorization on /api/admin/*", () => {
  it.each(["/stats", "/batches", "/payments"])(
    "%s returns 401 without/with invalid auth and 403 for non-admins",
    async (path) => {
      expect((await get(path, {}, "")).status).toBe(401);
      expect((await get(path, {}, "invalid-token")).status).toBe(401);
      expect((await get(path, {}, "operator")).status).toBe(403);
      expect((await get(path, {}, "user")).status).toBe(403);
      expect(usersCountMock).not.toHaveBeenCalled();
      expect(usersAggregateMock).not.toHaveBeenCalled();
      expect(Batch.find).not.toHaveBeenCalled();
      expect(Payment.find).not.toHaveBeenCalled();
      expect(Payment.aggregate).not.toHaveBeenCalled();
    },
  );
});

describe("GET /api/admin/stats", () => {
  // Mirrors the service window so the fill behaviour can be asserted exactly.
  function lastSixMonths(): string[] {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Dhaka",
      year: "numeric",
      month: "2-digit",
    }).formatToParts(new Date());
    const year = Number(parts.find((part) => part.type === "year")!.value);
    const month = Number(parts.find((part) => part.type === "month")!.value);
    return Array.from({ length: 6 }, (_, index) =>
      new Date(Date.UTC(year, month - 5 + index, 1)).toISOString().slice(0, 7),
    );
  }

  beforeEach(() => {
    usersAggregateMock.mockImplementation(() => ({
      toArray: async () => [
        { totalUsers: 0, totalOperators: 0, pendingOperators: 0 },
      ],
    }));
  });

  it("counts users, operators, pending operators and batches in one pass", async () => {
    usersAggregateMock.mockImplementation(() => ({
      toArray: async () => [
        { totalUsers: 12, totalOperators: 4, pendingOperators: 1 },
      ],
    }));
    const result = await get("/stats");
    expect(result.status).toBe(200);
    expect(result.body.message).toBe("Admin stats retrieved");
    expect(result.body.data).toMatchObject({
      totalUsers: 12,
      totalOperators: 4,
      pendingOperators: 1,
      totalBatches: 3,
    });
    // A single aggregation replaces the three separate users countDocuments.
    expect(usersCountMock).not.toHaveBeenCalled();
    expect(usersAggregateMock).toHaveBeenCalledTimes(1);
    const pipeline = usersAggregateMock.mock.calls[0][0] as Row[];
    expect(pipeline[1]).toEqual({ $project: { _id: 0 } });
    const group = pipeline[0].$group as Row;
    expect(group._id).toBeNull();
    expect(group.totalUsers).toEqual({ $sum: 1 });
    expect(group.totalOperators).toEqual({
      $sum: { $cond: [{ $eq: ["$role", "operator"] }, 1, 0] },
    });
    expect(group.pendingOperators).toEqual({
      $sum: {
        $cond: [
          { $and: [{ $eq: ["$role", "operator"] }, { $ne: ["$isVerified", true] }] },
          1,
          0,
        ],
      },
    });
    expect(Batch.countDocuments).toHaveBeenCalledWith({});
  });

  it("aggregates only VALID payments, deduped per order, into a filled six-month window", async () => {
    const months = lastSixMonths();
    const aggregateSpy = vi.spyOn(Payment, "aggregate").mockResolvedValue([
      { total: [{ revenue: 1200 }], monthly: [{ month: months[5], revenue: 1200 }] },
    ] as never);

    const result = await get("/stats");
    const pipeline = aggregateSpy.mock.calls[0][0] as unknown as Row[];
    expect(pipeline[0]).toEqual({ $match: { status: "VALID" } });
    expect(pipeline[1]).toEqual({ $sort: { createdAt: 1, _id: 1 } });
    expect(pipeline[2]).toMatchObject({ $group: { _id: "$orderId" } });

    expect(result.body.data.totalValidRevenue).toBe(1200);
    expect(result.body.data.monthlyRevenue).toEqual(
      months.map((month) => ({
        month,
        revenue: month === months[5] ? 1200 : 0,
      })),
    );
  });

  it("returns zero revenue and an all-zero window on an empty dataset", async () => {
    usersAggregateMock.mockImplementation(() => ({
      toArray: async () => [],
    }));
    batchRows = [];
    const result = await get("/stats");
    expect(result.body.data).toMatchObject({
      totalUsers: 0,
      totalOperators: 0,
      pendingOperators: 0,
      totalBatches: 0,
      totalValidRevenue: 0,
    });
    expect(result.body.data.monthlyRevenue).toHaveLength(6);
    expect(
      result.body.data.monthlyRevenue.every(
        (entry: { revenue: number }) => entry.revenue === 0,
      ),
    ).toBe(true);
  });

  it("rejects unknown query parameters before any read", async () => {
    expect((await get("/stats", { page: "1" })).status).toBe(400);
    expect(usersCountMock).not.toHaveBeenCalled();
    expect(usersAggregateMock).not.toHaveBeenCalled();
    expect(Payment.aggregate).not.toHaveBeenCalled();
  });
});

describe("GET /api/admin/batches", () => {
  it("returns the read-only batch contract with derived sold kg", async () => {
    const result = await get("/batches");
    expect(result.status).toBe(200);
    expect(result.body.message).toBe("Batches retrieved");
    expect(Batch.find).toHaveBeenCalledWith({}, batchProjection);
    expect(Batch.countDocuments).toHaveBeenCalledWith({});
    expect(sort).toHaveBeenCalledWith({ createdAt: -1, _id: -1 });
    expect(skip).toHaveBeenCalledWith(0);
    expect(limit).toHaveBeenCalledWith(10);
    expect(result.body.meta).toEqual({
      page: 1,
      limit: 10,
      total: 3,
      totalPages: 1,
    });
    expect(result.body.data).toHaveLength(3);
    expect(result.body.data[0]).toMatchObject({
      _id: "b3",
      title: "Cancelled batch",
      operatorEmail: "op@example.com",
      status: "cancelled",
      soldKg: 60,
    });
    expect(result.body.data[1].soldKg).toBe(50);
  });

  it("filters by status", async () => {
    const result = await get("/batches", { status: "open" });
    expect(Batch.find).toHaveBeenCalledWith({ status: "open" }, expect.anything());
    expect(Batch.countDocuments).toHaveBeenCalledWith({ status: "open" });
    expect(result.body.data.map((row: Row) => row._id)).toEqual(["b2", "b1"]);
    expect(result.body.meta).toEqual({
      page: 1,
      limit: 10,
      total: 2,
      totalPages: 1,
    });
  });

  it("paginates server-side", async () => {
    const result = await get("/batches", { page: "2", limit: "2" });
    expect(skip).toHaveBeenCalledWith(2);
    expect(limit).toHaveBeenCalledWith(2);
    expect(result.body.meta).toEqual({
      page: 2,
      limit: 2,
      total: 3,
      totalPages: 2,
    });
    expect(result.body.data).toHaveLength(1);
  });

  it("returns an empty page when nothing matches", async () => {
    batchRows = [];
    const result = await get("/batches");
    expect(result.body).toEqual({
      success: true,
      message: "Batches retrieved",
      data: [],
      meta: { page: 1, limit: 10, total: 0, totalPages: 0 },
    });
  });

  it.each([
    { page: "0" },
    { page: "-1" },
    { page: "1.5" },
    { limit: "0" },
    { limit: "51" },
    { status: "sold" },
    { status: ["open"] },
    { unknown: "1" },
  ])("rejects invalid query %j before reads", async (query) => {
    expect((await get("/batches", query)).status).toBe(400);
    expect(Batch.find).not.toHaveBeenCalled();
  });
});

describe("GET /api/admin/payments", () => {
  it("returns the transaction contract without internal payment fields", async () => {
    const result = await get("/payments");
    expect(result.status).toBe(200);
    expect(result.body.message).toBe("Payments retrieved");
    expect(Payment.find).toHaveBeenCalledWith({}, paymentProjection);
    expect(Payment.countDocuments).toHaveBeenCalledWith({});
    expect(sort).toHaveBeenCalledWith({ createdAt: -1, _id: -1 });
    expect(result.body.meta).toEqual({
      page: 1,
      limit: 10,
      total: 2,
      totalPages: 1,
    });
    expect(result.body.totalValidRevenue).toBe(0);
    expect(result.body.data[0]).not.toHaveProperty("valId");
    expect(result.body.data[0]).not.toHaveProperty("_id");
    expect(result.body.data[0]).not.toHaveProperty("raw");
    expect(result.body.data[0]).toMatchObject({
      tranId: "pi_valid",
      provider: "stripe",
      cardType: "bKash",
      buyerEmail: "buyer@example.com",
      operatorEmail: "op@example.com",
      cropName: "Mango",
      amount: 900,
      status: "VALID",
    });
  });

  it("filters by status and paginates", async () => {
    const result = await get("/payments", { status: "VALID", page: "1", limit: "1" });
    expect(Payment.find).toHaveBeenCalledWith({ status: "VALID" }, expect.anything());
    expect(Payment.countDocuments).toHaveBeenCalledWith({ status: "VALID" });
    expect(result.body.data).toHaveLength(1);
    expect(result.body.meta).toEqual({
      page: 1,
      limit: 1,
      total: 1,
      totalPages: 1,
    });
  });

  it("reports global VALID revenue regardless of the row filter", async () => {
    const aggregateSpy = vi
      .spyOn(Payment, "aggregate")
      .mockResolvedValue([{ revenue: 900 }] as never);

    const result = await get("/payments", { status: "FAILED" });
    expect(result.body.totalValidRevenue).toBe(900);
    expect(result.body.meta.total).toBe(1);

    const pipeline = aggregateSpy.mock.calls[0][0] as unknown as Row[];
    expect(pipeline[0]).toEqual({ $match: { status: "VALID" } });
    expect(pipeline[1]).toEqual({ $sort: { createdAt: 1, _id: 1 } });
    expect(pipeline[2]).toMatchObject({ $group: { _id: "$orderId" } });
    expect(pipeline[3]).toMatchObject({ $group: { _id: null } });
  });

  it("returns an empty page and zero revenue on an empty dataset", async () => {
    paymentRows = [];
    const result = await get("/payments");
    expect(result.body).toEqual({
      success: true,
      message: "Payments retrieved",
      data: [],
      meta: { page: 1, limit: 10, total: 0, totalPages: 0 },
      totalValidRevenue: 0,
    });
  });

  it.each([
    { page: "0" },
    { limit: "51" },
    { status: "valid" },
    { status: "PENDING" },
    { buyerEmail: "other@example.com" },
  ])("rejects invalid query %j before reads", async (query) => {
    expect((await get("/payments", query)).status).toBe(400);
    expect(Payment.find).not.toHaveBeenCalled();
    expect(Payment.aggregate).not.toHaveBeenCalled();
  });
});
