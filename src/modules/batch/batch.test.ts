import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { once } from "node:events";
import type { Server } from "node:http";

import supertest from "supertest";
import { ObjectId } from "mongodb";

import app from "../../app.js";
import { auth } from "../../lib/auth.js";
import { connectDatabase, db, mongoClient } from "../../config/database.js";
import { env } from "../../config/env.js";
import { Order } from "../order/order.model.js";

const stamp = Date.now();
const emails = {
  operator: `s14-operator-${stamp}@example.com`,
  pending: `s14-pending-${stamp}@example.com`,
  user: `s14-user-${stamp}@example.com`,
  owner: `s15-owner-${stamp}@example.com`,
};
type UserKey = keyof typeof emails;
const ids: Record<UserKey, string> = {
  operator: "",
  pending: "",
  user: "",
  owner: "",
};
const tokens: Record<UserKey, string> = {
  operator: "",
  pending: "",
  user: "",
  owner: "",
};

// Cleanup only touches fixtures created by this run.
const FIXTURE_PREFIX = `S14 Fixture ${stamp}`;

// Batches and orders written directly for the update/delete tests.
const fixtureBatches: Record<
  "open" | "closed" | "withOrder" | "pendingOrder",
  string
> = { open: "", closed: "", withOrder: "", pendingOrder: "" };
const fixtureOrderIds: string[] = [];

const cropIds: Record<"active" | "inactive" | "second", string> = {
  active: "",
  inactive: "",
  second: "",
};
const cropNames = {
  active: `${FIXTURE_PREFIX} Active Crop ${stamp}`,
  inactive: `${FIXTURE_PREFIX} Inactive Crop ${stamp}`,
};

function bearer(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

async function signToken(payload: Record<string, unknown>): Promise<string> {
  const { token } = await auth.api.signJWT({ body: { payload } });
  return token;
}

function batchBody(overrides: Record<string, unknown> = {}) {
  return {
    cropId: cropIds.active,
    title: `${FIXTURE_PREFIX} Batch ${stamp}`,
    description: "Fixture batch created by the S14 tests",
    image: "https://example.com/batch.png",
    district: "Dhaka",
    harvestDate: new Date(Date.now() + 36 * 3600 * 1000).toISOString(),
    totalKg: 500,
    pricePerKg: 60,
    minOrderKg: 10,
    deliveryCharge: 100,
    ...overrides,
  };
}

function postBatch(token: string, body: Record<string, unknown>) {
  return supertest(app).post("/api/batches").set(bearer(token)).send(body);
}

function patchBatch(token: string, id: string, body: Record<string, unknown>) {
  return supertest(app)
    .patch(`/api/batches/${id}`)
    .set(bearer(token))
    .send(body);
}

function deleteBatch(token: string, id: string) {
  return supertest(app).delete(`/api/batches/${id}`).set(bearer(token));
}

function patchStatus(token: string, id: string, status: string) {
  return supertest(app)
    .patch(`/api/batches/${id}/status`)
    .set(bearer(token))
    .send({ status });
}

async function findOrder(key: string) {
  return db
    .collection("orders")
    .findOne({ _id: new ObjectId(statusOrderIds[key]) });
}

async function findStatusBatch(key: keyof typeof statusBatchIds) {
  return db
    .collection("batches")
    .findOne({ _id: new ObjectId(statusBatchIds[key]) });
}

function orderFixture(
  batchId: string,
  status: string,
  paymentStatus: string,
  id: number,
) {
  return {
    batchId: new ObjectId(batchId),
    batchTitle: `${FIXTURE_PREFIX} Order ${id}`,
    cropName: cropNames.active,
    image: "https://example.com/order.png",
    harvestDate: new Date(Date.now() + 72 * 3600 * 1000),
    operatorEmail: emails.owner,
    farmName: "S15 Owner Farm",
    buyerName: "S15 Buyer",
    buyerEmail: `s15-buyer-${id}@example.com`,
    buyerPhone: "01700000000",
    deliveryAddress: "House 1, Dhaka",
    deliveryDistrict: "Dhaka",
    quantityKg: 20,
    pricePerKg: 55,
    deliveryCharge: 80,
    totalAmount: 1180,
    status,
    paymentStatus,
    createdAt: new Date(),
  };
}

// Batches and orders that drive the status transition tests.
const statusBatchIds: Record<
  "open" | "dispatched" | "cancel" | "foreign" | "race" | "rollback",
  string
> = {
  open: "",
  dispatched: "",
  cancel: "",
  foreign: "",
  race: "",
  rollback: "",
};
const statusOrderIds: Record<string, string> = {};
const paymentIds: string[] = [];

function statusBatchFixture(
  title: string,
  status: string,
  operatorEmail: string,
  operatorName: string,
  farmName: string,
) {
  return {
    cropId: new ObjectId(cropIds.active),
    cropName: cropNames.active,
    title: `${FIXTURE_PREFIX} ${title} ${stamp}`,
    description: `Status fixture batch ${title}`,
    image: "https://example.com/status.png",
    district: "Dhaka",
    category: "Fruit",
    harvestDate: new Date(Date.now() + 72 * 3600 * 1000),
    totalKg: 400,
    minOrderKg: 10,
    availableKg: 350,
    pricePerKg: 50,
    deliveryCharge: 90,
    operatorName,
    operatorEmail,
    farmName,
    status,
    createdAt: new Date(),
  };
}

let server: Server | null = null;

beforeAll(async () => {
  await connectDatabase();

  await auth.api.signUpEmail({
    body: {
      email: emails.operator,
      password: "Passw0rd1",
      name: "S14 Operator",
      role: "operator",
      farmName: "S14 Farm",
    },
  });
  await auth.api.signUpEmail({
    body: {
      email: emails.pending,
      password: "Passw0rd1",
      name: "S14 Pending",
      role: "operator",
      farmName: "S14 Pending Farm",
    },
  });
  await auth.api.signUpEmail({
    body: { email: emails.user, password: "Passw0rd1", name: "S14 User" },
  });
  await auth.api.signUpEmail({
    body: {
      email: emails.owner,
      password: "Passw0rd1",
      name: "S15 Owner",
      role: "operator",
      farmName: "S15 Owner Farm",
    },
  });
  // Verification is not writable through the auth API.
  await db
    .collection("users")
    .updateMany(
      { email: { $in: [emails.operator, emails.owner] } },
      { $set: { isVerified: true } },
    );

  for (const key of ["operator", "pending", "user", "owner"] as const) {
    const doc = await db.collection("users").findOne({ email: emails[key] });
    if (!doc) throw new Error(`fixture ${key} was not created`);
    ids[key] = String(doc._id);
  }

  const cropDocs = await db.collection("crops").insertMany([
    {
      name: cropNames.active,
      category: "Fruit",
      image: "https://example.com/active.png",
      season: "Summer",
      description: "Active fixture crop for S14",
      isActive: true,
      createdAt: new Date(),
    },
    {
      name: cropNames.inactive,
      category: "Vegetable",
      image: "https://example.com/inactive.png",
      season: "Winter",
      description: "Inactive fixture crop for S14",
      isActive: false,
      createdAt: new Date(),
    },
    {
      name: `${FIXTURE_PREFIX} Second Crop ${stamp}`,
      category: "Grain",
      image: "https://example.com/second.png",
      season: "Monsoon",
      description: "Second active fixture crop for S15",
      isActive: true,
      createdAt: new Date(),
    },
  ]);
  cropIds.active = String(cropDocs.insertedIds[0]);
  cropIds.inactive = String(cropDocs.insertedIds[1]);
  cropIds.second = String(cropDocs.insertedIds[2]);

  const now = Math.floor(Date.now() / 1000);
  for (const key of ["operator", "pending", "user", "owner"] as const) {
    tokens[key] = await signToken({
      sub: ids[key],
      role: key === "user" ? "user" : "operator",
      isVerified: key === "operator" || key === "owner",
      exp: now + 600,
    });
  }

  const ownerEmail = emails.owner;
  const batchDocs = await db.collection("batches").insertMany([
    {
      cropId: new ObjectId(cropIds.active),
      cropName: cropNames.active,
      title: `${FIXTURE_PREFIX} Open ${stamp}`,
      description: "Open fixture batch owned by S15 owner",
      image: "https://example.com/open.png",
      district: "Dhaka",
      category: "Fruit",
      harvestDate: new Date(Date.now() + 72 * 3600 * 1000),
      totalKg: 500,
      minOrderKg: 10,
      availableKg: 450,
      pricePerKg: 60,
      deliveryCharge: 100,
      operatorName: "S15 Owner",
      operatorEmail: ownerEmail,
      farmName: "S15 Owner Farm",
      status: "open",
      createdAt: new Date(),
    },
    {
      cropId: new ObjectId(cropIds.active),
      cropName: cropNames.active,
      title: `${FIXTURE_PREFIX} Closed ${stamp}`,
      description: "Dispatched fixture batch owned by S15 owner",
      image: "https://example.com/closed.png",
      district: "Khulna",
      category: "Fruit",
      harvestDate: new Date(Date.now() + 72 * 3600 * 1000),
      totalKg: 100,
      minOrderKg: 5,
      availableKg: 100,
      pricePerKg: 40,
      deliveryCharge: 50,
      operatorName: "S15 Owner",
      operatorEmail: ownerEmail,
      farmName: "S15 Owner Farm",
      status: "dispatched",
      createdAt: new Date(),
    },
    {
      cropId: new ObjectId(cropIds.active),
      cropName: cropNames.active,
      title: `${FIXTURE_PREFIX} Ordered ${stamp}`,
      description: "Fixture batch with a confirmed order",
      image: "https://example.com/ordered.png",
      district: "Sylhet",
      category: "Fruit",
      harvestDate: new Date(Date.now() + 72 * 3600 * 1000),
      totalKg: 200,
      minOrderKg: 10,
      availableKg: 150,
      pricePerKg: 55,
      deliveryCharge: 80,
      operatorName: "S15 Owner",
      operatorEmail: ownerEmail,
      farmName: "S15 Owner Farm",
      status: "open",
      createdAt: new Date(),
    },
    {
      cropId: new ObjectId(cropIds.active),
      cropName: cropNames.active,
      title: `${FIXTURE_PREFIX} Deletable ${stamp}`,
      description: "Fixture batch with only a pending order",
      image: "https://example.com/deletable.png",
      district: "Rajshahi",
      category: "Fruit",
      harvestDate: new Date(Date.now() + 72 * 3600 * 1000),
      totalKg: 300,
      minOrderKg: 10,
      availableKg: 300,
      pricePerKg: 45,
      deliveryCharge: 60,
      operatorName: "S15 Owner",
      operatorEmail: ownerEmail,
      farmName: "S15 Owner Farm",
      status: "open",
      createdAt: new Date(),
    },
  ]);
  fixtureBatches.open = String(batchDocs.insertedIds[0]);
  fixtureBatches.closed = String(batchDocs.insertedIds[1]);
  fixtureBatches.withOrder = String(batchDocs.insertedIds[2]);
  fixtureBatches.pendingOrder = String(batchDocs.insertedIds[3]);

  const orderDocs = await db
    .collection("orders")
    .insertMany([
      orderFixture(fixtureBatches.withOrder, "confirmed", "unpaid", stamp),
      orderFixture(fixtureBatches.pendingOrder, "pending", "unpaid", stamp),
    ]);
  fixtureOrderIds.push(
    ...Object.values(orderDocs.insertedIds).map((id) => String(id)),
  );

  const statusBatchDocs = await db
    .collection("batches")
    .insertMany([
      statusBatchFixture(
        "Status Open",
        "open",
        emails.owner,
        "S15 Owner",
        "S15 Owner Farm",
      ),
      statusBatchFixture(
        "Status Dispatched",
        "dispatched",
        emails.owner,
        "S15 Owner",
        "S15 Owner Farm",
      ),
      statusBatchFixture(
        "Status Cancel",
        "open",
        emails.owner,
        "S15 Owner",
        "S15 Owner Farm",
      ),
      statusBatchFixture(
        "Status Foreign",
        "open",
        emails.operator,
        "S14 Operator",
        "S14 Farm",
      ),
      statusBatchFixture(
        "Status Race",
        "open",
        emails.owner,
        "S15 Owner",
        "S15 Owner Farm",
      ),
      statusBatchFixture(
        "Status Rollback",
        "open",
        emails.owner,
        "S15 Owner",
        "S15 Owner Farm",
      ),
    ]);
  statusBatchIds.open = String(statusBatchDocs.insertedIds[0]);
  statusBatchIds.dispatched = String(statusBatchDocs.insertedIds[1]);
  statusBatchIds.cancel = String(statusBatchDocs.insertedIds[2]);
  statusBatchIds.foreign = String(statusBatchDocs.insertedIds[3]);
  statusBatchIds.race = String(statusBatchDocs.insertedIds[4]);
  statusBatchIds.rollback = String(statusBatchDocs.insertedIds[5]);

  const statusOrderDocs = await db
    .collection("orders")
    .insertMany([
      orderFixture(statusBatchIds.open, "confirmed", "unpaid", 601),
      orderFixture(statusBatchIds.open, "pending", "paid", 602),
      orderFixture(statusBatchIds.open, "pending", "unpaid", 603),
      orderFixture(statusBatchIds.dispatched, "dispatched", "paid", 604),
      orderFixture(statusBatchIds.dispatched, "pending", "paid", 605),
      orderFixture(statusBatchIds.dispatched, "pending", "unpaid", 606),
      orderFixture(statusBatchIds.cancel, "confirmed", "paid", 607),
      orderFixture(statusBatchIds.cancel, "pending", "paid", 608),
      orderFixture(statusBatchIds.cancel, "pending", "unpaid", 609),
      orderFixture(statusBatchIds.race, "pending", "unpaid", 610),
      orderFixture(statusBatchIds.rollback, "pending", "unpaid", 611),
      orderFixture(statusBatchIds.rollback, "confirmed", "paid", 612),
      orderFixture(statusBatchIds.race, "confirmed", "paid", 613),
      orderFixture(statusBatchIds.cancel, "confirmed", "unpaid", 614),
      orderFixture(statusBatchIds.dispatched, "dispatched", "unpaid", 615),
    ]);
  const statusOrderKeys = [
    "openConfirmedUnpaid",
    "openPendingPaid",
    "openPendingUnpaid",
    "dispDispatchedPaid",
    "dispPendingPaid",
    "dispPendingUnpaid",
    "cancelConfirmedPaid",
    "cancelPendingPaid",
    "cancelPendingUnpaid",
    "racePendingUnpaid",
    "rollbackPendingUnpaid",
    "rollbackConfirmedPaid",
    "raceConfirmedPaid",
    "cancelConfirmedUnpaid",
    "dispDispatchedUnpaid",
  ] as const;
  statusOrderKeys.forEach((key, index) => {
    statusOrderIds[key] = String(
      Object.values(statusOrderDocs.insertedIds)[index],
    );
  });

  const paymentDocs = await db.collection("payments").insertMany([
    {
      orderId: new ObjectId(statusOrderIds.cancelConfirmedPaid),
      batchId: new ObjectId(statusBatchIds.cancel),
      tranId: `S16-${stamp}-1`,
      valId: `VAL-S16-${stamp}-1`,
      amount: 1180,
      currency: "BDT",
      status: "VALID",
      buyerEmail: "s15-buyer-607@example.com",
      operatorEmail: emails.owner,
      cropName: cropNames.active,
      createdAt: new Date(),
    },
    {
      orderId: new ObjectId(statusOrderIds.openPendingPaid),
      batchId: new ObjectId(statusBatchIds.open),
      tranId: `S16-${stamp}-2`,
      valId: `VAL-S16-${stamp}-2`,
      amount: 1180,
      currency: "BDT",
      status: "VALID",
      buyerEmail: "s15-buyer-602@example.com",
      operatorEmail: emails.owner,
      cropName: cropNames.active,
      createdAt: new Date(),
    },
  ]);
  paymentIds.push(
    ...Object.values(paymentDocs.insertedIds).map((id) => String(id)),
  );

  const origin = new URL(env.BETTER_AUTH_URL);
  const port =
    origin.port !== ""
      ? Number(origin.port)
      : origin.protocol === "https:"
        ? 443
        : 80;

  try {
    server = app.listen(port);
    await once(server, "listening");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
    server = null;
  }

  // Warm the JWKS cache so token verification never races a key rotation.
  await supertest(app)
    .get("/api/users/me")
    .set(bearer(tokens.operator))
    .expect(200);
});

afterAll(async () => {
  await db
    .collection("batches")
    .deleteMany({ title: new RegExp(`^${FIXTURE_PREFIX}`) });
  await db
    .collection("orders")
    .deleteMany({ batchTitle: new RegExp(`^${FIXTURE_PREFIX} Order`) });
  await db.collection("payments").deleteMany({
    _id: { $in: paymentIds.map((id) => new ObjectId(id)) },
  });
  await db
    .collection("crops")
    .deleteMany({ name: new RegExp(`^${FIXTURE_PREFIX}`) });

  const userIds = Object.values(ids)
    .filter(Boolean)
    .map((id) => new ObjectId(id));
  if (userIds.length > 0) {
    await db.collection("account").deleteMany({ userId: { $in: userIds } });
    await db.collection("session").deleteMany({ userId: { $in: userIds } });
    await db.collection("users").deleteMany({ _id: { $in: userIds } });
  }

  const running = server;
  if (running) {
    running.closeAllConnections();
    await new Promise<void>((resolve) => {
      running.close(() => resolve());
    });
  }
  await mongoClient.close();
});

describe("batch RBAC", () => {
  it("requires authentication", async () => {
    const res = await supertest(app)
      .post("/api/batches")
      .send(batchBody())
      .expect(401);
    expect(res.body).toEqual({
      success: false,
      message: "Authentication required",
    });
  });

  it("rejects a user who is not an operator", async () => {
    const res = await postBatch(tokens.user, batchBody()).expect(403);
    expect(res.body).toEqual({ success: false, message: "Forbidden" });
  });

  it("rejects an unverified operator", async () => {
    const res = await postBatch(tokens.pending, batchBody()).expect(403);
    expect(res.body).toEqual({ success: false, message: "Forbidden" });
  });
});

describe("batch creation", () => {
  it("creates a batch with derived ownership and stock", async () => {
    const res = await postBatch(tokens.operator, batchBody()).expect(201);
    expect(res.body.success).toBe(true);
    expect(res.body.message).toBe("Batch created");
    expect(res.body.data).toMatchObject({
      cropId: cropIds.active,
      cropName: cropNames.active,
      category: "Fruit",
      district: "Dhaka",
      title: `${FIXTURE_PREFIX} Batch ${stamp}`,
      totalKg: 500,
      availableKg: 500,
      minOrderKg: 10,
      pricePerKg: 60,
      deliveryCharge: 100,
      operatorName: "S14 Operator",
      operatorEmail: emails.operator,
      farmName: "S14 Farm",
      status: "open",
    });

    const stored = await db
      .collection("batches")
      .findOne({ _id: new ObjectId(res.body.data._id) });
    expect(stored).not.toBeNull();
    expect(stored?.availableKg).toBe(stored?.totalKg);
    expect(stored?.status).toBe("open");
  });

  it("rejects client-supplied ownership, status and stock fields", async () => {
    const res = await postBatch(
      tokens.operator,
      batchBody({
        operatorEmail: "attacker@example.com",
        operatorName: "Attacker",
        farmName: "Attacker Farm",
        status: "delivered",
        availableKg: 0,
        cropName: "Something else",
      }),
    ).expect(400);
    expect(res.body.message).toBe("Validation failed");
    expect(JSON.stringify(res.body)).toContain("operatorEmail");
  });

  it("returns 404 for a missing crop", async () => {
    const res = await postBatch(
      tokens.operator,
      batchBody({ cropId: new ObjectId().toHexString() }),
    ).expect(404);
    expect(res.body).toEqual({ success: false, message: "Crop not found" });
  });

  it("returns 404 for an inactive crop", async () => {
    const res = await postBatch(
      tokens.operator,
      batchBody({ cropId: cropIds.inactive }),
    ).expect(404);
    expect(res.body).toEqual({ success: false, message: "Crop not found" });
  });
});

describe("batch validation", () => {
  it("rejects a malformed crop id", async () => {
    const res = await postBatch(
      tokens.operator,
      batchBody({ cropId: "not-an-id" }),
    ).expect(400);
    expect(res.body.errors).toEqual([
      { path: "body.cropId", message: expect.any(String) },
    ]);
  });

  it("rejects an unknown district", async () => {
    const res = await postBatch(
      tokens.operator,
      batchBody({ district: "Nowhere" }),
    ).expect(400);
    expect(res.body.errors).toEqual([
      { path: "body.district", message: expect.any(String) },
    ]);
  });

  it("rejects a missing required field", async () => {
    const body = batchBody();
    delete (body as Record<string, unknown>).title;
    const res = await postBatch(tokens.operator, body).expect(400);
    expect(res.body.errors).toEqual([
      { path: "body.title", message: expect.any(String) },
    ]);
  });

  it("rejects non-integer and non-positive quantities", async () => {
    const fractional = await postBatch(
      tokens.operator,
      batchBody({ totalKg: 10.5 }),
    ).expect(400);
    expect(fractional.body.errors[0].path).toBe("body.totalKg");

    const zero = await postBatch(
      tokens.operator,
      batchBody({ minOrderKg: 0 }),
    ).expect(400);
    expect(zero.body.errors[0].path).toBe("body.minOrderKg");

    const price = await postBatch(
      tokens.operator,
      batchBody({ pricePerKg: 0 }),
    ).expect(400);
    expect(price.body.errors[0].path).toBe("body.pricePerKg");

    const charge = await postBatch(
      tokens.operator,
      batchBody({ deliveryCharge: -1 }),
    ).expect(400);
    expect(charge.body.errors[0].path).toBe("body.deliveryCharge");
  });

  it("rejects a minimum order larger than the batch", async () => {
    const res = await postBatch(
      tokens.operator,
      batchBody({ totalKg: 50, minOrderKg: 100 }),
    ).expect(400);
    expect(res.body.errors).toEqual([
      {
        path: "body.minOrderKg",
        message: "Minimum order kg cannot exceed total kg",
      },
    ]);
  });

  it("rejects a harvest date that is not in the future", async () => {
    const past = await postBatch(
      tokens.operator,
      batchBody({
        harvestDate: new Date(Date.now() - 48 * 3600 * 1000).toISOString(),
      }),
    ).expect(400);
    expect(past.body.errors[0].path).toBe("body.harvestDate");

    const today = await postBatch(
      tokens.operator,
      batchBody({ harvestDate: new Date().toISOString() }),
    ).expect(400);
    expect(today.body.errors[0].path).toBe("body.harvestDate");
  });
});

describe("batch update RBAC", () => {
  it("requires authentication", async () => {
    await supertest(app)
      .patch(`/api/batches/${fixtureBatches.open}`)
      .send({ title: "Nope" })
      .expect(401);
    await supertest(app)
      .delete(`/api/batches/${fixtureBatches.open}`)
      .expect(401);
  });

  it("rejects non-operators and unverified operators", async () => {
    await patchBatch(tokens.user, fixtureBatches.open, {
      title: "Nope",
    }).expect(403);
    await deleteBatch(tokens.user, fixtureBatches.open).expect(403);
    await patchBatch(tokens.pending, fixtureBatches.open, {
      title: "Nope",
    }).expect(403);
    await deleteBatch(tokens.pending, fixtureBatches.open).expect(403);
  });

  it("forbids editing another operator's batch", async () => {
    const res = await patchBatch(tokens.operator, fixtureBatches.open, {
      title: "Hijacked",
    }).expect(403);
    expect(res.body).toEqual({ success: false, message: "Forbidden" });

    const del = await deleteBatch(tokens.operator, fixtureBatches.open).expect(
      403,
    );
    expect(del.body).toEqual({ success: false, message: "Forbidden" });

    const stored = await db
      .collection("batches")
      .findOne({ _id: new ObjectId(fixtureBatches.open) });
    expect(stored?.title).toBe(`${FIXTURE_PREFIX} Open ${stamp}`);
  });
});

describe("batch update", () => {
  it("rejects an invalid id with 400 and a missing batch with 404", async () => {
    await patchBatch(tokens.owner, "not-an-id", { title: "x" }).expect(400);
    await deleteBatch(tokens.owner, "not-an-id").expect(400);

    const missing = new ObjectId().toHexString();
    const notFound = await patchBatch(tokens.owner, missing, {
      title: "x",
    }).expect(404);
    expect(notFound.body).toEqual({
      success: false,
      message: "Batch not found",
    });
    await deleteBatch(tokens.owner, missing).expect(404);
  });

  it("rejects edits to a batch that is no longer open", async () => {
    const res = await patchBatch(tokens.owner, fixtureBatches.closed, {
      title: "Edited",
    }).expect(409);
    expect(res.body).toEqual({
      success: false,
      message: "Only open batches can be edited",
    });
  });

  it("rejects direct ownership, status and stock edits", async () => {
    const res = await patchBatch(tokens.owner, fixtureBatches.open, {
      status: "delivered",
      availableKg: 0,
      operatorEmail: "attacker@example.com",
    }).expect(400);
    expect(res.body.message).toBe("Validation failed");
    expect(JSON.stringify(res.body)).toContain("operatorEmail");
  });

  it("rejects an empty update", async () => {
    const res = await patchBatch(tokens.owner, fixtureBatches.open, {}).expect(
      400,
    );
    expect(res.body.message).toBe("Validation failed");
  });

  it("keeps minOrderKg within totalKg on partial updates", async () => {
    const res = await patchBatch(tokens.owner, fixtureBatches.open, {
      minOrderKg: 900,
    }).expect(400);
    expect(res.body.message).toBe("Minimum order kg cannot exceed total kg");
  });

  it("recalculates availableKg from the quantity already sold", async () => {
    // 500 total - 450 available = 50 kg already sold.
    const res = await patchBatch(tokens.owner, fixtureBatches.open, {
      totalKg: 600,
      title: `${FIXTURE_PREFIX} Open Updated ${stamp}`,
    }).expect(200);
    expect(res.body.data).toMatchObject({
      totalKg: 600,
      availableKg: 550,
      minOrderKg: 10,
      status: "open",
      operatorEmail: emails.owner,
    });

    const stored = await db
      .collection("batches")
      .findOne({ _id: new ObjectId(fixtureBatches.open) });
    expect(stored?.availableKg).toBe(550);
  });

  it("refuses to shrink totalKg below the sold quantity", async () => {
    const res = await patchBatch(tokens.owner, fixtureBatches.open, {
      totalKg: 40,
    }).expect(409);
    expect(res.body.message).toBe(
      "Total kg cannot be less than the quantity already sold",
    );

    const stored = await db
      .collection("batches")
      .findOne({ _id: new ObjectId(fixtureBatches.open) });
    expect(stored?.totalKg).toBe(600);
  });

  it("rejects minOrderKg above the current totalKg", async () => {
    const res = await patchBatch(tokens.owner, fixtureBatches.open, {
      minOrderKg: 700,
    }).expect(400);
    expect(res.body.message).toBe("Minimum order kg cannot exceed total kg");
  });

  it("rejects an invalid or inactive crop when the crop changes", async () => {
    await patchBatch(tokens.owner, fixtureBatches.open, {
      cropId: "not-an-id",
    }).expect(400);

    const res = await patchBatch(tokens.owner, fixtureBatches.open, {
      cropId: cropIds.inactive,
    }).expect(404);
    expect(res.body).toEqual({ success: false, message: "Crop not found" });
  });

  it("refreshes the crop snapshots when the crop changes", async () => {
    const res = await patchBatch(tokens.owner, fixtureBatches.open, {
      cropId: cropIds.second,
    }).expect(200);
    expect(res.body.data).toMatchObject({
      cropId: cropIds.second,
      cropName: `${FIXTURE_PREFIX} Second Crop ${stamp}`,
      category: "Grain",
      availableKg: 550,
      operatorEmail: emails.owner,
      farmName: "S15 Owner Farm",
    });
  });
});

describe("batch deletion", () => {
  it("refuses to delete a batch with a confirmed order", async () => {
    const res = await deleteBatch(
      tokens.owner,
      fixtureBatches.withOrder,
    ).expect(409);
    expect(res.body.message).toBe(
      "Batch has confirmed or fulfilled orders and cannot be deleted",
    );

    const batch = await db
      .collection("batches")
      .findOne({ _id: new ObjectId(fixtureBatches.withOrder) });
    expect(batch).not.toBeNull();

    const orders = await db
      .collection("orders")
      .find({ batchId: new ObjectId(fixtureBatches.withOrder) })
      .toArray();
    expect(orders).toHaveLength(1);
    expect(orders[0].status).toBe("confirmed");
  });

  it("deletes a batch whose orders are only pending and keeps them", async () => {
    const orderId = fixtureOrderIds[1];
    const res = await deleteBatch(
      tokens.owner,
      fixtureBatches.pendingOrder,
    ).expect(200);
    expect(res.body).toEqual({
      success: true,
      message: "Batch deleted",
      data: null,
    });

    const batch = await db
      .collection("batches")
      .findOne({ _id: new ObjectId(fixtureBatches.pendingOrder) });
    expect(batch).toBeNull();

    const order = await db
      .collection("orders")
      .findOne({ _id: new ObjectId(orderId) });
    expect(order).not.toBeNull();
    expect(order?.status).toBe("pending");
  });

  it("deletes an open batch without orders", async () => {
    const res = await deleteBatch(tokens.owner, fixtureBatches.open).expect(
      200,
    );
    expect(res.body.success).toBe(true);

    const batch = await db
      .collection("batches")
      .findOne({ _id: new ObjectId(fixtureBatches.open) });
    expect(batch).toBeNull();
  });

  it("returns 404 when the batch is already gone", async () => {
    const res = await deleteBatch(
      tokens.owner,
      fixtureBatches.pendingOrder,
    ).expect(404);
    expect(res.body).toEqual({ success: false, message: "Batch not found" });
  });
});

describe("batch status RBAC", () => {
  it("requires authentication", async () => {
    const res = await supertest(app)
      .patch(`/api/batches/${statusBatchIds.open}/status`)
      .send({ status: "dispatched" })
      .expect(401);
    expect(res.body).toEqual({
      success: false,
      message: "Authentication required",
    });
  });

  it("rejects non-operators and unverified operators", async () => {
    await patchStatus(tokens.user, statusBatchIds.open, "dispatched").expect(
      403,
    );
    await patchStatus(tokens.pending, statusBatchIds.open, "dispatched").expect(
      403,
    );
  });

  it("forbids transitioning another operator's batch", async () => {
    const res = await patchStatus(
      tokens.owner,
      statusBatchIds.foreign,
      "dispatched",
    ).expect(403);
    expect(res.body).toEqual({ success: false, message: "Forbidden" });

    const stored = await findStatusBatch("foreign");
    expect(stored?.status).toBe("open");
  });
});

describe("batch status validation", () => {
  it("rejects an invalid id with 400 and a missing batch with 404", async () => {
    await patchStatus(tokens.owner, "not-an-id", "dispatched").expect(400);

    const res = await patchStatus(
      tokens.owner,
      new ObjectId().toHexString(),
      "dispatched",
    ).expect(404);
    expect(res.body).toEqual({ success: false, message: "Batch not found" });
  });

  it("rejects a status outside the allowed set", async () => {
    const res = await patchStatus(tokens.owner, statusBatchIds.open, "open");
    expect(res.status).toBe(400);
    expect(res.body.message).toBe("Validation failed");
    expect(res.body.errors).toEqual([
      { path: "body.status", message: expect.any(String) },
    ]);
  });

  it("rejects extra fields in the body", async () => {
    const res = await supertest(app)
      .patch(`/api/batches/${statusBatchIds.open}/status`)
      .set(bearer(tokens.owner))
      .send({ status: "dispatched", availableKg: 0 })
      .expect(400);
    expect(JSON.stringify(res.body)).toContain("availableKg");
  });
});

describe("batch status transitions", () => {
  it.each([
    ["open", "delivered"],
    ["dispatched", "dispatched"],
    ["dispatched", "cancelled"],
    ["delivered", "dispatched"],
    ["delivered", "delivered"],
    ["delivered", "cancelled"],
    ["cancelled", "dispatched"],
    ["cancelled", "delivered"],
    ["cancelled", "cancelled"],
  ])("rejects %s → %s without changing the batch", async (from, to) => {
    const { insertedId } = await db
      .collection("batches")
      .insertOne(
        statusBatchFixture(
          `Invalid ${from} to ${to}`,
          from,
          emails.owner,
          "S15 Owner",
          "S15 Owner Farm",
        ),
      );
    const before = await db.collection("batches").findOne({ _id: insertedId });
    await patchStatus(tokens.owner, String(insertedId), to).expect(409);
    expect(await db.collection("batches").findOne({ _id: insertedId })).toEqual(
      before,
    );
  });

  it("moves an open batch to dispatched and propagates to orders", async () => {
    const res = await patchStatus(
      tokens.owner,
      statusBatchIds.open,
      "dispatched",
    ).expect(200);
    expect(res.body).toEqual({
      success: true,
      message: "Batch status updated",
      data: expect.objectContaining({
        _id: statusBatchIds.open,
        status: "dispatched",
        totalKg: 400,
        availableKg: 350,
      }),
    });

    // confirmed and paid orders follow; pending/unpaid ones do not.
    expect((await findOrder("openConfirmedUnpaid"))?.status).toBe("dispatched");
    expect((await findOrder("openPendingPaid"))?.status).toBe("dispatched");
    expect((await findOrder("openPendingUnpaid"))?.status).toBe("pending");

    const stored = await findStatusBatch("open");
    expect(stored?.totalKg).toBe(400);
    expect(stored?.availableKg).toBe(350);
  });

  it("rejects invalid transitions with 409", async () => {
    const wrongTarget = await patchStatus(
      tokens.owner,
      statusBatchIds.open,
      "cancelled",
    ).expect(409);
    expect(wrongTarget.body.message).toBe(
      "Cannot change batch status from dispatched to cancelled",
    );

    const same = await patchStatus(
      tokens.owner,
      statusBatchIds.dispatched,
      "dispatched",
    ).expect(409);
    expect(same.body.message).toBe(
      "Cannot change batch status from dispatched to dispatched",
    );

    const fromOpen = await patchStatus(
      tokens.owner,
      statusBatchIds.cancel,
      "delivered",
    ).expect(409);
    expect(fromOpen.body.message).toBe(
      "Cannot change batch status from open to delivered",
    );
  });

  it("moves a dispatched batch to delivered and follows its orders", async () => {
    await patchStatus(
      tokens.owner,
      statusBatchIds.dispatched,
      "delivered",
    ).expect(200);

    expect((await findOrder("dispDispatchedPaid"))?.status).toBe("delivered");
    expect((await findOrder("dispPendingPaid"))?.status).toBe("delivered");
    expect((await findOrder("dispDispatchedUnpaid"))?.status).toBe("delivered");
    expect((await findOrder("dispPendingUnpaid"))?.status).toBe("pending");

    const stored = await findStatusBatch("dispatched");
    expect(stored?.status).toBe("delivered");
    expect(stored?.availableKg).toBe(350);
  });

  it("refuses transitions out of delivered", async () => {
    const res = await patchStatus(
      tokens.owner,
      statusBatchIds.dispatched,
      "dispatched",
    ).expect(409);
    expect(res.body.message).toBe(
      "Cannot change batch status from delivered to dispatched",
    );
  });

  it("cancels an open batch and flags paid orders for refund", async () => {
    const paymentsBefore = await db
      .collection("payments")
      .find({ _id: { $in: paymentIds.map((id) => new ObjectId(id)) } })
      .toArray();

    const res = await patchStatus(
      tokens.owner,
      statusBatchIds.cancel,
      "cancelled",
    ).expect(200);
    expect(res.body.data.status).toBe("cancelled");

    const confirmed = await findOrder("cancelConfirmedPaid");
    expect(confirmed?.status).toBe("cancelled");
    expect(confirmed?.paymentStatus).toBe("refund_pending");

    expect(await findOrder("cancelConfirmedUnpaid")).toMatchObject({
      status: "cancelled",
      paymentStatus: "refund_pending",
    });

    const pendingPaid = await findOrder("cancelPendingPaid");
    expect(pendingPaid?.status).toBe("cancelled");
    expect(pendingPaid?.paymentStatus).toBe("refund_pending");

    const pendingUnpaid = await findOrder("cancelPendingUnpaid");
    expect(pendingUnpaid?.status).toBe("cancelled");
    expect(pendingUnpaid?.paymentStatus).toBe("unpaid");

    // Payment records and stock are never touched by a status change.
    const paymentsAfter = await db
      .collection("payments")
      .find({ _id: { $in: paymentIds.map((id) => new ObjectId(id)) } })
      .toArray();
    expect(paymentsAfter).toEqual(paymentsBefore);

    const stored = await findStatusBatch("cancel");
    expect(stored?.totalKg).toBe(400);
    expect(stored?.availableKg).toBe(350);
  });

  it("refuses transitions out of cancelled", async () => {
    const res = await patchStatus(
      tokens.owner,
      statusBatchIds.cancel,
      "dispatched",
    ).expect(409);
    expect(res.body.message).toBe(
      "Cannot change batch status from cancelled to dispatched",
    );
  });
});

describe("batch status concurrency", () => {
  it("lets exactly one of two racing transitions win", async () => {
    const results = await Promise.all([
      patchStatus(tokens.owner, statusBatchIds.race, "dispatched"),
      patchStatus(tokens.owner, statusBatchIds.race, "dispatched"),
    ]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 409]);

    const stored = await findStatusBatch("race");
    expect(stored?.status).toBe("dispatched");
    expect((await findOrder("racePendingUnpaid"))?.status).toBe("pending");
    expect((await findOrder("raceConfirmedPaid"))?.status).toBe("dispatched");
  });

  it("commits only one of competing dispatch and cancellation requests", async () => {
    const { insertedId } = await db
      .collection("batches")
      .insertOne(
        statusBatchFixture(
          "Competing transitions",
          "open",
          emails.owner,
          "S15 Owner",
          "S15 Owner Farm",
        ),
      );
    const { insertedId: orderId } = await db
      .collection("orders")
      .insertOne(orderFixture(String(insertedId), "confirmed", "paid", 616));
    const results = await Promise.all([
      patchStatus(tokens.owner, String(insertedId), "dispatched"),
      patchStatus(tokens.owner, String(insertedId), "cancelled"),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    const winner = results.find((result) => result.status === 200)!;
    const batch = await db.collection("batches").findOne({ _id: insertedId });
    expect(batch?.status).toBe(winner.body.data.status);
    expect(
      await db.collection("orders").findOne({ _id: orderId }),
    ).toMatchObject({
      status: batch?.status,
      paymentStatus: batch?.status === "cancelled" ? "refund_pending" : "paid",
    });
  });
});

describe("batch status rollback", () => {
  it("rolls the batch back when an order update fails", async () => {
    const spy = vi
      .spyOn(Order, "updateMany")
      .mockRejectedValueOnce(new Error("order write failed"));

    try {
      const res = await patchStatus(
        tokens.owner,
        statusBatchIds.rollback,
        "dispatched",
      ).expect(500);
      expect(res.body).toEqual({
        success: false,
        message: "Internal server error",
      });
    } finally {
      spy.mockRestore();
    }

    // The batch update was in the same transaction, so it was rolled back.
    const stored = await findStatusBatch("rollback");
    expect(stored?.status).toBe("open");
    expect((await findOrder("rollbackPendingUnpaid"))?.status).toBe("pending");
  });

  it("rolls back earlier order writes when the second cancellation update fails", async () => {
    const batchBefore = await findStatusBatch("rollback");
    const paidBefore = await findOrder("rollbackConfirmedPaid");
    const unpaidBefore = await findOrder("rollbackPendingUnpaid");
    const updateMany = Order.updateMany.bind(Order);
    const spy = vi
      .spyOn(Order, "updateMany")
      .mockImplementationOnce(updateMany)
      .mockRejectedValueOnce(new Error("second order write failed"));

    try {
      await patchStatus(
        tokens.owner,
        statusBatchIds.rollback,
        "cancelled",
      ).expect(500);
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
    }

    expect(await findStatusBatch("rollback")).toEqual(batchBefore);
    expect(await findOrder("rollbackConfirmedPaid")).toEqual(paidBefore);
    expect(await findOrder("rollbackPendingUnpaid")).toEqual(unpaidBefore);
  });
});
