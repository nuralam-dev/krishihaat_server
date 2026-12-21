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
      email: role.endsWith("missing-email") ? "" : "buyer@example.com",
      role:
        role === "operator-missing-email"
          ? "operator"
          : role === "operator" || role === "admin"
            ? role
            : "user",
      isVerified: true,
    };
    next();
  }) satisfies RequestHandler,
}));

import { Batch } from "../batch/batch.model.js";
import { Order } from "../order/order.model.js";
import { Payment } from "../payment/payment.model.js";
import dashboardRouter from "./dashboard.route.js";

const app = express();
app.use("/api/dashboard", dashboardRouter);

type Row = Record<string, unknown>;

afterEach(() => vi.restoreAllMocks());

describe("GET /api/dashboard/buyer authorization", () => {
  it("requires authentication, the user role and an email before aggregating", async () => {
    const aggregate = vi
      .spyOn(Order, "aggregate")
      .mockResolvedValue([] as never);

    await supertest(app).get("/api/dashboard/buyer").expect(401);
    for (const role of ["operator", "admin"]) {
      await supertest(app)
        .get("/api/dashboard/buyer")
        .set("Authorization", role)
        .expect(403);
    }
    await supertest(app)
      .get("/api/dashboard/buyer")
      .set("Authorization", "missing-email")
      .expect(401);

    expect(aggregate).not.toHaveBeenCalled();
  });

  it("keeps the operator dashboard restricted while serving buyers", async () => {
    const aggregate = vi
      .spyOn(Order, "aggregate")
      .mockResolvedValue([] as never);

    await supertest(app)
      .get("/api/dashboard/operator")
      .set("Authorization", "user")
      .expect(403);
    expect(aggregate).not.toHaveBeenCalled();

    await supertest(app)
      .get("/api/dashboard/buyer")
      .set("Authorization", "user")
      .expect(200);
    expect(aggregate).toHaveBeenCalledTimes(1);
  });
});

describe("GET /api/dashboard/buyer aggregation", () => {
  it("scopes a single $facet pass to the authenticated buyer email", async () => {
    const aggregate = vi.spyOn(Order, "aggregate").mockResolvedValue([
      {
        totals: [{ totalOrders: 6 }],
        active: [{ activeOrders: 2 }],
        purchased: [{ totalKgPurchased: 40, totalSpent: 4000 }],
      },
    ] as never);

    const response = await supertest(app)
      .get("/api/dashboard/buyer")
      .set("Authorization", "user")
      .expect(200);

    expect(response.body).toEqual({
      success: true,
      data: {
        totalOrders: 6,
        activeOrders: 2,
        totalKgPurchased: 40,
        totalSpent: 4000,
      },
    });
    expect(aggregate).toHaveBeenCalledTimes(1);

    const pipeline = aggregate.mock.calls[0][0] as unknown as Row[];
    expect(pipeline).toHaveLength(2);
    expect(pipeline[0]).toEqual({
      $match: { buyerEmail: "buyer@example.com" },
    });

    const facet = (pipeline[1] as { $facet: Record<string, Row[]> }).$facet;
    expect(Object.keys(facet).sort()).toEqual([
      "active",
      "purchased",
      "totals",
    ]);
    expect(facet.totals).toEqual([
      { $group: { _id: null, totalOrders: { $sum: 1 } } },
    ]);
    expect(facet.active[0]).toEqual({
      $match: { status: { $in: ["confirmed", "dispatched"] } },
    });
    // Kg and spend count only fulfilled/active paid purchases: failed,
    // pending, cancelled, unpaid and refund_pending orders never match.
    expect(facet.purchased[0]).toEqual({
      $match: {
        status: { $in: ["confirmed", "dispatched", "delivered"] },
        paymentStatus: "paid",
      },
    });
    expect(facet.purchased[1]).toEqual({
      $group: {
        _id: null,
        totalKgPurchased: { $sum: "$quantityKg" },
        totalSpent: { $sum: "$totalAmount" },
      },
    });
  });

  it("returns the zeroed empty-state contract when no orders match", async () => {
    const aggregate = vi.spyOn(Order, "aggregate");
    // Both the no-document case and an all-empty $facet result.
    for (const result of [
      [],
      [{ totals: [], active: [], purchased: [] }],
    ] as unknown[]) {
      aggregate.mockResolvedValue(result as never);

      const response = await supertest(app)
        .get("/api/dashboard/buyer")
        .set("Authorization", "user")
        .expect(200);

      expect(response.body).toEqual({
        success: true,
        data: {
          totalOrders: 0,
          activeOrders: 0,
          totalKgPurchased: 0,
          totalSpent: 0,
        },
      });
    }
    expect(aggregate).toHaveBeenCalledTimes(2);
  });

  it("rounds purchased kg and BDT totals to two decimals", async () => {
    vi.spyOn(Order, "aggregate").mockResolvedValue([
      {
        totals: [{ totalOrders: 3 }],
        active: [{ activeOrders: 1 }],
        purchased: [{ totalKgPurchased: 7.777, totalSpent: 4999.999 }],
      },
    ] as never);

    const response = await supertest(app)
      .get("/api/dashboard/buyer")
      .set("Authorization", "user")
      .expect(200);

    expect(response.body.data).toEqual({
      totalOrders: 3,
      activeOrders: 1,
      totalKgPurchased: 7.78,
      totalSpent: 5000,
    });
  });
});

describe("GET /api/dashboard/operator statistics", () => {
  function mockReads() {
    const batches = vi.spyOn(Batch, "countDocuments").mockResolvedValue(0);
    const orders = vi.spyOn(Order, "countDocuments").mockResolvedValue(0);
    const kg = vi.spyOn(Order, "aggregate").mockResolvedValue([] as never);
    const revenue = vi
      .spyOn(Payment, "aggregate")
      .mockResolvedValue([] as never);
    const lean = vi.fn().mockResolvedValue([]);
    const limit = vi.fn().mockReturnValue({ lean });
    const sort = vi.fn().mockReturnValue({ limit });
    const recent = vi.spyOn(Order, "find").mockReturnValue({ sort } as never);
    return { batches, orders, kg, revenue, recent, sort, limit };
  }

  it("requires an authenticated operator with an email before reading statistics", async () => {
    const reads = mockReads();
    await supertest(app).get("/api/dashboard/operator").expect(401);
    for (const role of ["user", "admin"]) {
      await supertest(app)
        .get("/api/dashboard/operator")
        .set("Authorization", role)
        .expect(403);
    }
    await supertest(app)
      .get("/api/dashboard/operator")
      .set("Authorization", "operator-missing-email")
      .expect(401);
    for (const read of [
      reads.batches,
      reads.orders,
      reads.kg,
      reads.revenue,
      reads.recent,
    ]) {
      expect(read).not.toHaveBeenCalled();
    }
  });

  it("preserves response fields and scopes every read to the authenticated operator", async () => {
    const reads = mockReads();
    reads.batches.mockResolvedValueOnce(9).mockResolvedValueOnce(3);
    reads.orders
      .mockResolvedValueOnce(12)
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce(5);
    reads.kg.mockResolvedValue([{ totalKgSold: 42.125 }] as never);
    reads.revenue.mockResolvedValue([
      {
        total: [{ revenue: 12345.5 }],
        monthly: [],
      },
    ] as never);

    const response = await supertest(app)
      .get("/api/dashboard/operator")
      .query({ operatorEmail: "other@example.com" })
      .set("Authorization", "operator")
      .expect(200);
    expect(response.body).toEqual({
      success: true,
      data: {
        totalHarvests: 9,
        activeHarvests: 3,
        totalOrders: 12,
        pendingOrders: 2,
        deliveredOrders: 5,
        totalKgSold: 42.13,
        totalRevenue: 12345.5,
        monthlyRevenue: expect.any(Array),
        recentOrders: [],
      },
    });
    const scope = { operatorEmail: "buyer@example.com" };
    expect(reads.batches.mock.calls).toEqual([
      [scope],
      [{ ...scope, status: "open" }],
    ]);
    expect(reads.orders.mock.calls).toEqual([
      [scope],
      [{ ...scope, status: "pending" }],
      [{ ...scope, status: "delivered" }],
    ]);
    // An allowlist excludes cancelled/failed/pending orders, while paid
    // excludes unpaid and refund_pending even for delivered orders.
    expect(reads.kg).toHaveBeenCalledExactlyOnceWith([
      {
        $match: {
          ...scope,
          status: { $in: ["confirmed", "dispatched", "delivered"] },
          paymentStatus: "paid",
        },
      },
      { $group: { _id: null, totalKgSold: { $sum: "$quantityKg" } } },
    ]);
    const revenuePipeline = reads.revenue.mock.calls[0][0] as unknown as Row[];
    expect(revenuePipeline[0]).toEqual({
      $match: { ...scope, status: "VALID" },
    });
    expect(revenuePipeline[2]).toEqual({
      $group: {
        _id: "$orderId",
        amount: { $first: "$amount" },
        createdAt: { $first: "$createdAt" },
      },
    });
    expect(reads.recent.mock.calls[0][0]).toEqual(scope);
    expect(reads.sort).toHaveBeenCalledWith({ createdAt: -1, _id: -1 });
    expect(reads.limit).toHaveBeenCalledWith(5);
    expect(response.body.data.monthlyRevenue).toHaveLength(6);
  });

  it("returns zero statistics and six empty revenue months when no records match", async () => {
    mockReads();
    const response = await supertest(app)
      .get("/api/dashboard/operator")
      .set("Authorization", "operator")
      .expect(200);
    expect(response.body.data).toEqual({
      totalHarvests: 0,
      activeHarvests: 0,
      totalOrders: 0,
      pendingOrders: 0,
      deliveredOrders: 0,
      totalKgSold: 0,
      totalRevenue: 0,
      monthlyRevenue: expect.any(Array),
      recentOrders: [],
    });
    expect(response.body.data.monthlyRevenue).toHaveLength(6);
    for (const month of response.body.data.monthlyRevenue) {
      expect(month).toEqual({
        month: expect.stringMatching(/^\d{4}-\d{2}$/),
        revenue: 0,
      });
    }
  });
});
