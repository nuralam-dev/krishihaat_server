import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { once } from "node:events";
import type { Server } from "node:http";

import supertest from "supertest";
import { ObjectId } from "mongodb";

import app from "../../app.js";
import { auth } from "../../lib/auth.js";
import { connectDatabase, db, mongoClient } from "../../config/database.js";
import { env } from "../../config/env.js";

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

// Fixtures carry this prefix so an interrupted run is swept without ever
// touching the seeded demo crops or batches.
const FIXTURE_PREFIX = "S14 Fixture";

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

let server: Server | null = null;

beforeAll(async () => {
  await connectDatabase();

  const stale = await db
    .collection("users")
    .find({ email: /^s1[45]-/ }, { projection: { _id: 1 } })
    .toArray();
  if (stale.length > 0) {
    const staleIds = stale.map((doc) => doc._id);
    await db.collection("account").deleteMany({ userId: { $in: staleIds } });
    await db.collection("session").deleteMany({ userId: { $in: staleIds } });
    await db.collection("users").deleteMany({ _id: { $in: staleIds } });
  }
  await db
    .collection("crops")
    .deleteMany({ name: new RegExp(`^${FIXTURE_PREFIX}`) });
  await db
    .collection("batches")
    .deleteMany({ title: new RegExp(`^${FIXTURE_PREFIX}`) });
  await db
    .collection("orders")
    .deleteMany({ batchTitle: new RegExp(`^${FIXTURE_PREFIX} Order`) });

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
