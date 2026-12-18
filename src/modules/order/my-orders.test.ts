import express from "express";
import type { RequestHandler } from "express";
import supertest from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";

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
      role: role === "operator" || role === "admin" ? role : "user",
      isVerified: true,
    };
    next();
  }) satisfies RequestHandler,
}));
vi.mock("../batch/batch.model.js", () => ({ Batch: {} }));
vi.mock("../user/user.service.js", () => ({ getProfile: vi.fn() }));

import { Order, statuses } from "./order.model.js";
import orderRouter from "./order.route.js";
import { myOrdersSchema } from "./order.validation.js";

const app = express();
app.use("/api/orders", orderRouter);

function mockOrders(data: unknown[] = [], total = data.length) {
  const chain = {
    sort: vi.fn().mockReturnThis(),
    skip: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    lean: vi.fn().mockResolvedValue(data),
  };
  const find = vi.spyOn(Order, "find").mockReturnValue(chain as never);
  const count = vi.spyOn(Order, "countDocuments").mockResolvedValue(total);
  return { ...chain, find, count };
}

afterEach(() => vi.restoreAllMocks());

describe("GET /api/orders/my-orders", () => {
  it("requires authentication and the user role, and rejects missing email", async () => {
    const { find, count } = mockOrders();
    await supertest(app).get("/api/orders/my-orders").expect(401);
    for (const role of ["operator", "admin"]) {
      await supertest(app).get("/api/orders/my-orders")
        .set("Authorization", role).expect(403);
    }
    await supertest(app).get("/api/orders/my-orders")
      .set("Authorization", "missing-email").expect(401);
    expect(find).not.toHaveBeenCalled();
    expect(count).not.toHaveBeenCalled();
  });

  it("returns the empty contract with default pagination", async () => {
    const { find, count, sort, skip, limit } = mockOrders();
    const response = await supertest(app).get("/api/orders/my-orders")
      .set("Authorization", "user").expect(200);
    expect(response.body).toEqual({
      success: true,
      data: [],
      meta: { page: 1, limit: 10, total: 0, totalPages: 0 },
    });
    expect(find.mock.calls[0][0]).toEqual({ buyerEmail: "buyer@example.com" });
    expect(count).toHaveBeenCalledWith({ buyerEmail: "buyer@example.com" });
    expect(sort).toHaveBeenCalledWith({ createdAt: -1, _id: -1 });
    expect(skip).toHaveBeenCalledWith(0);
    expect(limit).toHaveBeenCalledWith(10);
    expect(find.mock.calls[0][1]).toEqual(Object.fromEntries([
      "_id", "batchId", "image", "batchTitle", "cropName", "farmName",
      "quantityKg", "pricePerKg", "deliveryCharge", "totalAmount",
      "harvestDate", "status", "paymentStatus", "createdAt",
    ].map((field) => [field, 1])));
  });

  it("scopes filtered results and count to the buyer and paginates snapshots", async () => {
    const snapshots = [{ _id: "order-id", batchTitle: "Stored title" }];
    const { find, count, skip, limit } = mockOrders(snapshots, 51);
    const response = await supertest(app)
      .get("/api/orders/my-orders?page=2&limit=50&status=confirmed")
      .set("Authorization", "user").expect(200);
    const filter = { buyerEmail: "buyer@example.com", status: "confirmed" };
    expect(find.mock.calls[0][0]).toEqual(filter);
    expect(count).toHaveBeenCalledWith(filter);
    expect(skip).toHaveBeenCalledWith(50);
    expect(limit).toHaveBeenCalledWith(50);
    expect(response.body).toEqual({
      success: true, data: snapshots,
      meta: { page: 2, limit: 50, total: 51, totalPages: 2 },
    });
  });

  it.each([
    "page=0", "page=-1", "page=1.5", "page=1e2",
    "page=9007199254740991", "limit=0", "limit=51", "limit=1.5",
    "status=unknown", "buyerEmail=other@example.com", "paymentStatus=paid",
    "page=1&page=2", "status[$ne]=cancelled",
  ])("rejects invalid or unsupported query %s before database access", async (query) => {
    const { find, count } = mockOrders();
    await supertest(app).get(`/api/orders/my-orders?${query}`)
      .set("Authorization", "user").expect(400);
    expect(find).not.toHaveBeenCalled();
    expect(count).not.toHaveBeenCalled();
  });

  it.each(statuses)("accepts existing order status %s", (status) => {
    expect(myOrdersSchema.parse({ query: { status } }).query)
      .toEqual({ page: 1, limit: 10, status });
  });
});
