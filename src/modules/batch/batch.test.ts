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
};
type UserKey = keyof typeof emails;
const ids: Record<UserKey, string> = { operator: "", pending: "", user: "" };
const tokens: Record<UserKey, string> = { operator: "", pending: "", user: "" };

// Fixtures carry this prefix so an interrupted run is swept without ever
// touching the seeded demo crops or batches.
const FIXTURE_PREFIX = "S14 Fixture";

const cropIds: Record<"active" | "inactive", string> = {
  active: "",
  inactive: "",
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

let server: Server | null = null;

beforeAll(async () => {
  await connectDatabase();

  const stale = await db
    .collection("users")
    .find({ email: /^s14-/ }, { projection: { _id: 1 } })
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
  // Verification is not writable through the auth API.
  await db
    .collection("users")
    .updateOne({ email: emails.operator }, { $set: { isVerified: true } });

  for (const key of ["operator", "pending", "user"] as const) {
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
  ]);
  cropIds.active = String(cropDocs.insertedIds[0]);
  cropIds.inactive = String(cropDocs.insertedIds[1]);

  const now = Math.floor(Date.now() / 1000);
  for (const key of ["operator", "pending", "user"] as const) {
    tokens[key] = await signToken({
      sub: ids[key],
      role: key === "user" ? "user" : "operator",
      isVerified: key === "operator",
      exp: now + 600,
    });
  }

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
