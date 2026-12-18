import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { once } from "node:events";
import type { Server } from "node:http";
import { ObjectId } from "mongodb";
import supertest from "supertest";

import app from "../../app.js";
import { connectDatabase, db, mongoClient } from "../../config/database.js";
import { env } from "../../config/env.js";
import { auth } from "../../lib/auth.js";
import { Batch } from "../batch/batch.model.js";
import { Order } from "./order.model.js";

const prefix = `S18-${new ObjectId()}`;
const users = ["user", "operator", "admin"].map((role) => ({
  _id: new ObjectId(),
  name: `${prefix} Buyer`,
  email: `${prefix}-${role}@example.com`,
  role,
  isVerified: true,
}));
const tokens: string[] = [];
const batchIds: ObjectId[] = [];
let server: Server | null = null;
function midnight() {
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Dhaka",
  }).format(new Date());
  return new Date(`${day}T00:00:00+06:00`);
}
async function fixture(overrides: Record<string, unknown> = {}) {
  const _id = new ObjectId();
  batchIds.push(_id);
  await db.collection("batches").insertOne({
    _id,
    cropId: new ObjectId(),
    cropName: `${prefix} Mango`,
    title: `${prefix} Batch`,
    description: "Test batch",
    image: "https://example.com/mango.png",
    district: "Dhaka",
    category: "Fruit",
    harvestDate: midnight(),
    totalKg: 100,
    minOrderKg: 5,
    availableKg: 20,
    pricePerKg: 12.345,
    deliveryCharge: 7.89,
    operatorName: "Operator",
    operatorEmail: `${prefix}-farm@example.com`,
    farmName: "Test Farm",
    status: "open",
    createdAt: new Date(),
    __v: 0,
    ...overrides,
  });
  return String(_id);
}
function body(batchId: string, overrides: Record<string, unknown> = {}) {
  return {
    batchId,
    quantityKg: 5,
    buyerPhone: "01712345678",
    deliveryAddress: "House 1, Road 2, Dhaka",
    deliveryDistrict: "Dhaka",
    deliveryPostcode: "1200",
    ...overrides,
  };
}
function post(payload: Record<string, unknown>, token = tokens[0]) {
  const req = supertest(app).post("/api/orders");
  if (token) req.set("Authorization", `Bearer ${token}`);
  return req.send(payload);
}

beforeAll(async () => {
  await connectDatabase();
  await db.collection("users").insertMany(users);
  for (const user of users) {
    // Forged role claims must not override the role loaded by requireAuth.
    const { token } = await auth.api.signJWT({
      body: {
        payload: {
          sub: String(user._id),
          role: "user",
          exp: Math.floor(Date.now() / 1000) + 600,
        },
      },
    });
    tokens.push(token);
  }
  const origin = new URL(env.BETTER_AUTH_URL);
  try {
    server = app.listen(
      Number(origin.port || (origin.protocol === "https:" ? 443 : 80)),
    );
    await once(server, "listening");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
    server = null;
  }
});

afterAll(async () => {
  try {
    await db.collection("orders").deleteMany({ batchId: { $in: batchIds } });
    await db.collection("batches").deleteMany({ _id: { $in: batchIds } });
    await db
      .collection("users")
      .deleteMany({ _id: { $in: users.map((user) => user._id) } });
  } finally {
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    await mongoClient.close();
  }
});

describe("buyer order creation", () => {
  it("requires authentication and excludes operators and admins", async () => {
    const id = await fixture();
    await post(body(id), "").expect(401);
    await post(body(id), tokens[1]).expect(403);
    await post(body(id), tokens[2]).expect(403);
    expect(
      await db
        .collection("orders")
        .countDocuments({ batchId: new ObjectId(id) }),
    ).toBe(0);
  });

  it("derives identity and snapshots, rounds totals, and keeps stock unchanged", async () => {
    const id = await fixture();
    const result = await post(body(id)).expect(201);
    expect(result.body).toMatchObject({
      success: true,
      message: "Order created",
      data: {
        batchId: id,
        batchTitle: `${prefix} Batch`,
        cropName: `${prefix} Mango`,
        image: "https://example.com/mango.png",
        harvestDate: midnight().toISOString(),
        operatorEmail: `${prefix}-farm@example.com`,
        farmName: "Test Farm",
        buyerName: users[0].name,
        buyerEmail: users[0].email,
        deliveryPostcode: "1200",
        pricePerKg: 12.345,
        deliveryCharge: 7.89,
        quantityKg: 5,
        totalAmount: 69.62,
        status: "pending",
        paymentStatus: "unpaid",
      },
    });
    const stored = await db
      .collection("orders")
      .findOne({ _id: new ObjectId(result.body.data._id) });
    expect(stored?.totalAmount).toBe(69.62);
    expect(stored?.deliveryPostcode).toBe("1200");
    await post(body(id, { quantityKg: 20 })).expect(201);
    await post(body(id, { quantityKg: 20 })).expect(201);
    expect(
      await db.collection("batches").findOne({ _id: new ObjectId(id) }),
    ).toMatchObject({ availableKg: 20, totalKg: 100 });
  });

  it("enforces minimum, available stock and sold-out limits", async () => {
    const id = await fixture();
    await post(body(id, { quantityKg: 4 })).expect(400);
    await post(body(id, { quantityKg: 21 })).expect(409);
    await post(body(await fixture({ availableKg: 0 }))).expect(409);
  });

  it("trims delivery postcodes and preserves leading zeros in the snapshot", async () => {
    const id = await fixture();
    const result = await post(body(id, { deliveryPostcode: " 0123 " })).expect(201);
    expect(result.body.data.deliveryPostcode).toBe("0123");
    const stored = await db.collection("orders").findOne({ _id: new ObjectId(result.body.data._id) });
    expect(stored?.deliveryPostcode).toBe("0123");
  });

  it("rejects missing, closed and expired batches with the Dhaka day cutoff", async () => {
    await post(body(String(new ObjectId()))).expect(404);
    for (const status of ["dispatched", "delivered", "cancelled"]) {
      await post(body(await fixture({ status }))).expect(409);
    }
    await post(
      body(await fixture({ harvestDate: new Date(midnight().getTime() - 1) })),
    ).expect(409);
    await post(
      body(
        await fixture({
          harvestDate: new Date(midnight().getTime() + 86400000),
        }),
      ),
    ).expect(201);
  });

  it.each([
    "pricePerKg",
    "deliveryCharge",
    "totalAmount",
    "buyerName",
    "buyerEmail",
    "operatorEmail",
    "status",
    "paymentStatus",
    "farmName",
  ])("rejects client-controlled %s", async (field) => {
    const id = await fixture();
    await post(body(id, { [field]: "manipulated" })).expect(400);
    expect(
      await db
        .collection("orders")
        .countDocuments({ batchId: new ObjectId(id) }),
    ).toBe(0);
  });

  it.each([
    { batchId: "invalid" },
    { quantityKg: 0 },
    { quantityKg: -1 },
    { quantityKg: 1.5 },
    { quantityKg: "5" },
    { buyerPhone: "123" },
    { buyerPhone: "01212345678" },
    { deliveryAddress: "   " },
    { deliveryAddress: "a".repeat(501) },
    { deliveryDistrict: "Unknown" },
    { deliveryPostcode: undefined },
    { deliveryPostcode: null },
    { deliveryPostcode: 1234 },
    { deliveryPostcode: "" },
    { deliveryPostcode: "   " },
    { deliveryPostcode: "123" },
    { deliveryPostcode: "12345" },
    { deliveryPostcode: "12a4" },
    { deliveryPostcode: "12 34" },
    { deliveryPostcode: "১২৩৪" },
  ])("validates input %j", async (patch) => {
    await post(body(await fixture(), patch)).expect(400);
  });

  it.each(["cancel", "delete"])(
    "rejects ordering if a concurrent %s wins",
    async (action) => {
      const id = await fixture();
      const updateOne = Batch.updateOne.bind(Batch);
      const spy = vi
        .spyOn(Batch, "updateOne")
        .mockImplementationOnce((...args) => {
          // Change the batch after the transaction's snapshot read, forcing a
          // real MongoDB write conflict and transaction retry.
          const change =
            action === "cancel"
              ? db
                  .collection("batches")
                  .updateOne(
                    { _id: new ObjectId(id) },
                    { $set: { status: "cancelled" } },
                  )
              : db.collection("batches").deleteOne({ _id: new ObjectId(id) });
          const query = updateOne(...args);
          const exec = query.exec.bind(query);
          query.exec = async () => {
            await change;
            return exec();
          };
          return query;
        });
      try {
        await post(body(id)).expect(action === "cancel" ? 409 : 404);
      } finally {
        spy.mockRestore();
      }
      expect(
        await db
          .collection("orders")
          .countDocuments({ batchId: new ObjectId(id) }),
      ).toBe(0);
    },
  );

  it("rolls back the batch lock if inserting the order fails", async () => {
    const id = await fixture();
    const spy = vi
      .spyOn(Order, "create")
      .mockRejectedValueOnce(new Error("insert failed"));
    try {
      await post(body(id)).expect(500);
    } finally {
      spy.mockRestore();
    }
    expect(
      await db.collection("batches").findOne({ _id: new ObjectId(id) }),
    ).toMatchObject({ __v: 0, availableKg: 20 });
    expect(
      await db
        .collection("orders")
        .countDocuments({ batchId: new ObjectId(id) }),
    ).toBe(0);
  });
});
