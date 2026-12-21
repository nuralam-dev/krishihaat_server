import type { Request, RequestHandler, Response } from "express";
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


import { Payment } from "./payment.model.js";
import paymentRouter from "./payment.route.js";

type Row = Record<string, unknown>;
type HistoryBody = {
  success: boolean;
  data?: Row[];
  meta?: { page: number; limit: number; total: number; totalPages: number };
};
let rows: Row[];
const sort = vi.fn().mockReturnThis();
const skip = vi.fn().mockReturnThis();
const limit = vi.fn().mockReturnThis();
const fields = ["orderId", "batchId", "tranId", "cropName", "amount",
  "currency", "cardType", "status", "createdAt"];
const fetchMock = vi.fn();

async function get(query: Row = {}, auth = "user", path = "/my-payments") {
  return new Promise<{ status: number; body: HistoryBody }>((resolve, reject) => {
    let status = 200;
    const req = { method: "GET", url: path,
      headers: { authorization: auth || undefined }, query, params: {} } as unknown as Request;
    const res = {
      locals: {},
      status(value: number) { status = value; return this; },
      json(body: unknown) {
        resolve({ status, body: JSON.parse(JSON.stringify(body)) });
        return this;
      },
    } as unknown as Response;
    paymentRouter(req, res, (error?: unknown) => {
      if (error instanceof Error && "status" in error)
        resolve({ status: Number(error.status), body: { success: false } });
      else reject(error ?? new Error("Unhandled history route"));
    });
  });
}

beforeEach(() => {
  rows = [
    { _id: "2", buyerEmail: "buyer@example.com", operatorEmail: "buyer@example.com",
      orderId: "order", batchId: "batch", tranId: "tran", cropName: "Mango",
      amount: 100, currency: "BDT", cardType: "VISA", status: "VALID",
      createdAt: new Date("2026-12-01"), valId: "secret",
      sessionKey: "secret", raw: { password: "secret" } },
    { _id: "1", buyerEmail: "other@example.com", status: "FAILED" },
  ];
  sort.mockClear(); skip.mockClear(); limit.mockClear();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(Payment, "find").mockImplementation(((filter: Row, projection: Row) => ({
    sort, skip, limit,
    lean: async () => rows
      .filter(row => Object.entries(filter).every(([key, value]) => row[key] === value))
      .slice(skip.mock.lastCall![0], skip.mock.lastCall![0] + limit.mock.lastCall![0])
      .map(row => Object.fromEntries(Object.entries(row).filter(([key]) => projection[key] === 1))),
  })) as never);
  vi.spyOn(Payment, "countDocuments").mockImplementation(((filter: Row) =>
    Promise.resolve(rows.filter(row =>
      Object.entries(filter).every(([key, value]) => row[key] === value)).length)) as never);
});
afterEach(() => {
  expect(fetchMock).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("GET /api/payments/my-payments", () => {
  it.each([["", 401], ["operator", 403], ["admin", 403], ["missing-email", 401]] as const)(
    "rejects %s", async (auth, status) => {
      expect((await get({}, auth)).status).toBe(status);
      expect(Payment.find).not.toHaveBeenCalled();
    });
  it("returns the exact safe buyer contract and default pagination", async () => {
    const result = await get();
    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      success: true,
      data: [Object.fromEntries(fields.map(key => [key,
        key === "createdAt" ? "2026-12-01T00:00:00.000Z" : rows[0][key]]))],
      meta: { page: 1, limit: 10, total: 1, totalPages: 1 },
    });
    expect(Payment.find).toHaveBeenCalledWith({ buyerEmail: "buyer@example.com" },
      { _id: 0, ...Object.fromEntries(fields.map(key => [key, 1])) });
    expect(Payment.countDocuments).toHaveBeenCalledWith({ buyerEmail: "buyer@example.com" });
    expect(sort).toHaveBeenCalledWith({ createdAt: -1, _id: -1 });
  });
  it.each(["VALID", "FAILED", "CANCELLED"])("filters %s and paginates", async status => {
    const result = await get({ status, page: "2", limit: "50" });
    expect(result.body.data).toEqual([]);
    expect(result.body.meta).toEqual({
      page: 2, limit: 50, total: status === "VALID" ? 1 : 0,
      totalPages: status === "VALID" ? 1 : 0,
    });
    expect(Payment.countDocuments).toHaveBeenCalledWith({ buyerEmail: "buyer@example.com", status });
    expect(skip).toHaveBeenCalledWith(50);
    expect(limit).toHaveBeenCalledWith(50);
  });
  it.each([
    { page: "0" }, { page: "-1" }, { page: "1.5" }, { page: "1e2" },
    { page: "9007199254740991" }, { limit: "0" }, { limit: "51" },
    { limit: ["10", "20"] }, { status: "valid" }, { status: "PENDING" },
    { buyerEmail: "other@example.com" },
  ])("rejects invalid query %j before reads", async query => {
    expect((await get(query)).status).toBe(400);
    expect(Payment.find).not.toHaveBeenCalled();
  });
  it("omits optional cardType when absent and returns empty histories", async () => {
    delete rows[0].cardType;
    expect((await get()).body.data![0]).not.toHaveProperty("cardType");
    rows = [];
    expect((await get()).body).toEqual({ success: true, data: [],
      meta: { page: 1, limit: 10, total: 0, totalPages: 0 } });
  });
  it("preserves the operator projection and ownership", async () => {
    const result = await get({}, "operator", "/operator-payments");
    expect(result.status).toBe(200);
    expect(Payment.find).toHaveBeenCalledWith({ operatorEmail: "buyer@example.com" }, {
      _id: 0, orderId: 1, tranId: 1, cropName: 1, buyerEmail: 1,
      amount: 1, currency: 1, status: 1, createdAt: 1,
    });
  });
});
