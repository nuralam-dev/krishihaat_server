import express from "express";
import type { ErrorRequestHandler, RequestHandler } from "express";
import supertest from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../middlewares/requireAuth.js", () => ({
  requireAuth: ((req, res, next) => {
    const role = req.headers.authorization;
    if (!role) {
      res.sendStatus(401);
      return;
    }
    req.user = {
      id: "operator-id",
      email: role === "missing-email" ? "" : "owner@example.com",
      role: role === "missing-email" ? "operator" : (role as "operator"),
      isVerified: true,
    };
    next();
  }) satisfies RequestHandler,
}));

import router from "./batch.route.js";
import { Batch } from "./batch.model.js";
import { Order } from "../order/order.model.js";
import { Payment } from "../payment/payment.model.js";

const app = express();
app.use("/api/batches", router);
app.use(((error, _req, res, _next) => {
  void _next;
  res
    .status(error.status ?? 500)
    .json({ success: false, message: error.message });
}) satisfies ErrorRequestHandler);
const id = "507f1f77bcf86cd799439011";
const url = `/api/batches/${id}/orders`;
afterEach(() => vi.restoreAllMocks());

function reads() {
  const batch = vi.spyOn(Batch, "findById").mockReturnValue({
    lean: vi.fn().mockResolvedValue({
      operatorEmail: "owner@example.com",
      availableKg: 75,
    }),
  } as never);
  const lean = vi.fn().mockResolvedValue([]);
  const limit = vi.fn().mockReturnValue({ lean });
  const skip = vi.fn().mockReturnValue({ limit });
  const sort = vi.fn().mockReturnValue({ skip });
  const find = vi.spyOn(Order, "find").mockReturnValue({ sort } as never);
  const count = vi.spyOn(Order, "countDocuments").mockResolvedValue(0);
  const kg = vi.spyOn(Order, "aggregate").mockResolvedValue([] as never);
  const revenue = vi.spyOn(Payment, "aggregate").mockResolvedValue([] as never);
  return { batch, lean, limit, skip, sort, find, count, kg, revenue };
}

describe("batch orders read endpoint", () => {
  it("rejects unauthenticated, non-operator, missing email, invalid ids and pagination before reads", async () => {
    const mocks = reads();
    await supertest(app).get(url).expect(401);
    for (const role of ["user", "admin"]) {
      await supertest(app).get(url).set("Authorization", role).expect(403);
    }
    await supertest(app)
      .get(url)
      .set("Authorization", "missing-email")
      .expect(401);
    await supertest(app)
      .get("/api/batches/invalid/orders")
      .set("Authorization", "operator")
      .expect(400);
    for (const query of [
      { page: "0" },
      { limit: "51" },
      { page: "1.5" },
      { page: "9007199254740991" },
      { operatorEmail: "other@example.com" },
    ]) {
      await supertest(app)
        .get(url)
        .query(query)
        .set("Authorization", "operator")
        .expect(400);
    }
    expect(mocks.batch).not.toHaveBeenCalled();
    expect(mocks.find).not.toHaveBeenCalled();
    expect(mocks.kg).not.toHaveBeenCalled();
    expect(mocks.revenue).not.toHaveBeenCalled();
  });

  it("rejects missing and another operator's batches before reading any orders or payments", async () => {
    const mocks = reads();
    for (const [batch, status] of [
      [null, 404],
      [{ operatorEmail: "other@example.com" }, 403],
    ] as const) {
      mocks.batch.mockReturnValue({
        lean: vi.fn().mockResolvedValue(batch),
      } as never);
      await supertest(app)
        .get(url)
        .set("Authorization", "operator")
        .expect(status);
    }
    expect(mocks.find).not.toHaveBeenCalled();
    expect(mocks.count).not.toHaveBeenCalled();
    expect(mocks.kg).not.toHaveBeenCalled();
    expect(mocks.revenue).not.toHaveBeenCalled();
  });

  it("paginates delivery snapshots while computing scoped totals across the entire batch", async () => {
    const mocks = reads();
    const row = {
      _id: id,
      buyerName: "Buyer",
      buyerPhone: "01712345678",
      deliveryDistrict: "Dhaka",
      deliveryAddress: "Address",
      quantityKg: 5,
      totalAmount: 500,
      status: "confirmed",
      paymentStatus: "paid",
    };
    mocks.lean.mockResolvedValue([row]);
    mocks.count.mockResolvedValue(21);
    mocks.kg.mockResolvedValue([{ totalKgSold: 25.125 }] as never);
    mocks.revenue.mockResolvedValue([{ totalRevenue: 2500 }] as never);
    const response = await supertest(app)
      .get(url)
      .query({ page: 2, limit: 5 })
      .set("Authorization", "operator")
      .expect(200);
    expect(response.body).toEqual({
      success: true,
      message: "Batch orders retrieved",
      data: [row],
      meta: { page: 2, limit: 5, total: 21, totalPages: 5 },
      summary: {
        totalOrders: 21,
        totalKgSold: 25.13,
        availableKg: 75,
        totalRevenue: 2500,
      },
    });
    const scope = mocks.find.mock.calls[0][0] as unknown as {
      batchId: unknown;
      operatorEmail: string;
    };
    expect(scope).toEqual({
      batchId: expect.anything(),
      operatorEmail: "owner@example.com",
    });
    expect(String(scope?.batchId)).toBe(id);
    expect(mocks.find.mock.calls[0][1]).toEqual({
      _id: 1,
      buyerName: 1,
      buyerPhone: 1,
      deliveryDistrict: 1,
      deliveryAddress: 1,
      quantityKg: 1,
      totalAmount: 1,
      status: 1,
      paymentStatus: 1,
    });
    expect(mocks.sort).toHaveBeenCalledWith({ createdAt: -1, _id: -1 });
    expect(mocks.skip).toHaveBeenCalledWith(5);
    expect(mocks.limit).toHaveBeenCalledWith(5);
    expect(mocks.count).toHaveBeenCalledExactlyOnceWith(scope);
    expect(mocks.kg).toHaveBeenCalledExactlyOnceWith([
      {
        $match: {
          ...scope,
          status: { $in: ["confirmed", "dispatched", "delivered"] },
          paymentStatus: "paid",
        },
      },
      { $group: { _id: null, totalKgSold: { $sum: "$quantityKg" } } },
    ]);
    expect(mocks.revenue).toHaveBeenCalledExactlyOnceWith([
      { $match: { ...scope, status: "VALID" } },
      { $sort: { createdAt: 1, _id: 1 } },
      { $group: { _id: "$orderId", amount: { $first: "$amount" } } },
      { $group: { _id: null, totalRevenue: { $sum: "$amount" } } },
    ]);
  });

  it("retains whole-batch summary on an empty page beyond the last", async () => {
    const mocks = reads();
    mocks.count.mockResolvedValue(1);
    mocks.kg.mockResolvedValue([{ totalKgSold: 5 }] as never);
    mocks.revenue.mockResolvedValue([{ totalRevenue: 500 }] as never);
    const response = await supertest(app)
      .get(url)
      .query({ page: 9 })
      .set("Authorization", "operator")
      .expect(200);
    expect(response.body.data).toEqual([]);
    expect(response.body.summary).toEqual({
      totalOrders: 1,
      totalKgSold: 5,
      availableKg: 75,
      totalRevenue: 500,
    });
  });

  it("defaults pagination and returns zero totals without losing available stock", async () => {
    reads();
    const response = await supertest(app)
      .get(url)
      .set("Authorization", "operator")
      .expect(200);
    expect(response.body).toEqual({
      success: true,
      message: "Batch orders retrieved",
      data: [],
      meta: { page: 1, limit: 10, total: 0, totalPages: 0 },
      summary: {
        totalOrders: 0,
        totalKgSold: 0,
        availableKg: 75,
        totalRevenue: 0,
      },
    });
  });
});
