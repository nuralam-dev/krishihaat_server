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
  admin: `s12-admin-${stamp}@example.com`,
  user: `s12-user-${stamp}@example.com`,
};
const ids: Record<keyof typeof emails, string> = { admin: "", user: "" };
const tokens: Record<keyof typeof emails, string> = { admin: "", user: "" };

// Fixtures carry this prefix so leftovers from an interrupted run are swept
// without ever touching the seeded demo crops.
const CROP_PREFIX = "S12 Fixture";
const BATCH_TITLE = "S12 Fixture Batch";

const createdCropIds: ObjectId[] = [];

function bearer(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

async function signToken(payload: Record<string, unknown>): Promise<string> {
  const { token } = await auth.api.signJWT({ body: { payload } });
  return token;
}

type CropData = { _id: string; name: string; isActive: boolean };

async function createCrop(
  name: string,
  extra: Record<string, unknown> = {},
): Promise<CropData> {
  const res = await supertest(app)
    .post("/api/crops")
    .set(bearer(tokens.admin))
    .send({
      name,
      category: "Fruit",
      image: "https://example.com/crop.png",
      season: "Summer",
      description: `Demo crop for ${name}`,
      ...extra,
    })
    .expect(201);
  createdCropIds.push(new ObjectId(res.body.data._id));
  return res.body.data as CropData;
}

async function adminList(): Promise<CropData[]> {
  const res = await supertest(app)
    .get("/api/crops/admin")
    .set(bearer(tokens.admin))
    .expect(200);
  return res.body.data as CropData[];
}

let server: Server | null = null;

beforeAll(async () => {
  await connectDatabase();

  const stale = await db
    .collection("users")
    .find({ email: /^s12-/ }, { projection: { _id: 1 } })
    .toArray();
  if (stale.length > 0) {
    const staleIds = stale.map((doc) => doc._id);
    await db.collection("account").deleteMany({ userId: { $in: staleIds } });
    await db.collection("session").deleteMany({ userId: { $in: staleIds } });
    await db.collection("users").deleteMany({ _id: { $in: staleIds } });
  }
  await db
    .collection("crops")
    .deleteMany({ name: new RegExp(`^${CROP_PREFIX}`) });
  await db
    .collection("batches")
    .deleteMany({ title: new RegExp(`^${BATCH_TITLE}`) });

  await auth.api.signUpEmail({
    body: { email: emails.admin, password: "Passw0rd1", name: "S12 Admin" },
  });
  await auth.api.signUpEmail({
    body: { email: emails.user, password: "Passw0rd1", name: "S12 User" },
  });
  // Roles are not writable through the auth API.
  await db
    .collection("users")
    .updateOne({ email: emails.admin }, { $set: { role: "admin" } });

  for (const key of ["admin", "user"] as const) {
    const doc = await db.collection("users").findOne({ email: emails[key] });
    if (!doc) throw new Error(`fixture ${key} was not created`);
    ids[key] = String(doc._id);
  }

  const now = Math.floor(Date.now() / 1000);
  tokens.admin = await signToken({
    sub: ids.admin,
    role: "admin",
    isVerified: false,
    exp: now + 600,
  });
  tokens.user = await signToken({
    sub: ids.user,
    role: "user",
    isVerified: false,
    exp: now + 600,
  });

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
    .get("/api/crops/admin")
    .set(bearer(tokens.admin))
    .expect(200);
});

afterAll(async () => {
  if (createdCropIds.length > 0) {
    await db.collection("crops").deleteMany({ _id: { $in: createdCropIds } });
  }
  await db
    .collection("crops")
    .deleteMany({ name: new RegExp(`^${CROP_PREFIX}`) });
  await db
    .collection("batches")
    .deleteMany({ title: new RegExp(`^${BATCH_TITLE}`) });

  const userIds = [ids.admin, ids.user].map((id) => new ObjectId(id));
  await db.collection("account").deleteMany({ userId: { $in: userIds } });
  await db.collection("session").deleteMany({ userId: { $in: userIds } });
  await db.collection("users").deleteMany({ _id: { $in: userIds } });

  const running = server;
  if (running) {
    running.closeAllConnections();
    await new Promise<void>((resolve) => {
      running.close(() => resolve());
    });
  }
  await mongoClient.close();
});

describe("crop RBAC", () => {
  it("serves the public list without a token", async () => {
    const res = await supertest(app).get("/api/crops").expect(200);
    expect(res.body.success).toBe(true);
    expect(Array.isArray(res.body.data)).toBe(true);
  });

  it("serves a public crop detail without a token", async () => {
    const crop = await createCrop(`${CROP_PREFIX} Public`);
    const res = await supertest(app).get(`/api/crops/${crop._id}`).expect(200);
    expect(res.body.data._id).toBe(crop._id);
  });

  it("restricts the admin list to admins", async () => {
    await supertest(app).get("/api/crops/admin").expect(401);
    const res = await supertest(app)
      .get("/api/crops/admin")
      .set(bearer(tokens.user))
      .expect(403);
    expect(res.body).toEqual({ success: false, message: "Forbidden" });
    await supertest(app)
      .get("/api/crops/admin")
      .set(bearer(tokens.admin))
      .expect(200);
  });

  it("restricts creation to admins", async () => {
    const body = {
      name: `${CROP_PREFIX} Blocked`,
      category: "Fruit",
      image: "https://example.com/crop.png",
      season: "Summer",
      description: "should never be created",
    };
    const anon = await supertest(app).post("/api/crops").send(body).expect(401);
    expect(anon.body).toEqual({
      success: false,
      message: "Authentication required",
    });
    await supertest(app)
      .post("/api/crops")
      .set(bearer(tokens.user))
      .send(body)
      .expect(403);
  });

  it("restricts updates and deletion to admins", async () => {
    const id = new ObjectId().toHexString();
    await supertest(app)
      .patch(`/api/crops/${id}`)
      .send({ name: "x" })
      .expect(401);
    await supertest(app)
      .patch(`/api/crops/${id}`)
      .set(bearer(tokens.user))
      .send({ name: "x" })
      .expect(403);
    await supertest(app).delete(`/api/crops/${id}`).expect(401);
    await supertest(app)
      .delete(`/api/crops/${id}`)
      .set(bearer(tokens.user))
      .expect(403);
  });
});

describe("crop CRUD", () => {
  it("creates a crop and reads it back", async () => {
    const crop = await createCrop(`${CROP_PREFIX} Mango`);
    expect(crop.name).toBe(`${CROP_PREFIX} Mango`);
    expect(crop.isActive).toBe(true);

    const detail = await supertest(app)
      .get(`/api/crops/${crop._id}`)
      .expect(200);
    expect(detail.body.data).toMatchObject({
      _id: crop._id,
      category: "Fruit",
    });

    const list = await supertest(app).get("/api/crops").expect(200);
    expect(list.body.data.some((item: CropData) => item._id === crop._id)).toBe(
      true,
    );
  });

  it("rejects an invalid body", async () => {
    const res = await supertest(app)
      .post("/api/crops")
      .set(bearer(tokens.admin))
      .send({
        name: `${CROP_PREFIX} Bad`,
        category: "Grains",
        image: "https://example.com/crop.png",
        season: "Summer",
        description: "invalid category",
      })
      .expect(400);
    expect(res.body).toEqual({
      success: false,
      message: "Validation failed",
      errors: [{ path: "body.category", message: expect.any(String) }],
    });
  });

  it("rejects a duplicate name", async () => {
    await createCrop(`${CROP_PREFIX} Dup`);
    const res = await supertest(app)
      .post("/api/crops")
      .set(bearer(tokens.admin))
      .send({
        name: `${CROP_PREFIX} dup`,
        category: "Fruit",
        image: "https://example.com/crop.png",
        season: "Summer",
        description: "duplicate",
      })
      .expect(409);
    expect(res.body).toEqual({
      success: false,
      message: "A crop with this name already exists",
    });
  });

  it("returns 404 for an unknown or malformed id", async () => {
    const missing = await supertest(app)
      .get(`/api/crops/${new ObjectId().toHexString()}`)
      .expect(404);
    expect(missing.body).toEqual({ success: false, message: "Crop not found" });

    const malformed = await supertest(app)
      .get("/api/crops/not-an-id")
      .expect(400);
    expect(malformed.body.message).toBe("Validation failed");
  });

  it("keeps inactive crops out of the public views", async () => {
    const crop = await createCrop(`${CROP_PREFIX} Hidden`, {
      isActive: false,
    });

    await supertest(app).get(`/api/crops/${crop._id}`).expect(404);
    const publicList = await supertest(app).get("/api/crops").expect(200);
    expect(
      publicList.body.data.some((item: CropData) => item._id === crop._id),
    ).toBe(false);

    const adminItems = await adminList();
    expect(adminItems.some((item) => item._id === crop._id)).toBe(true);
  });

  it("updates fields and toggles isActive", async () => {
    const crop = await createCrop(`${CROP_PREFIX} Update`);

    const patched = await supertest(app)
      .patch(`/api/crops/${crop._id}`)
      .set(bearer(tokens.admin))
      .send({ season: "Winter", isActive: false })
      .expect(200);
    expect(patched.body.data).toMatchObject({
      season: "Winter",
      isActive: false,
    });

    await supertest(app).get(`/api/crops/${crop._id}`).expect(404);
    await supertest(app)
      .patch(`/api/crops/${crop._id}`)
      .set(bearer(tokens.admin))
      .send({ isActive: true })
      .expect(200);
    const restored = await supertest(app)
      .get(`/api/crops/${crop._id}`)
      .expect(200);
    expect(restored.body.data.isActive).toBe(true);
  });

  it("renames a crop but rejects renaming onto another", async () => {
    const first = await createCrop(`${CROP_PREFIX} First`);
    const second = await createCrop(`${CROP_PREFIX} Second`);

    await supertest(app)
      .patch(`/api/crops/${first._id}`)
      .set(bearer(tokens.admin))
      .send({ name: `${CROP_PREFIX} Renamed` })
      .expect(200);

    const res = await supertest(app)
      .patch(`/api/crops/${second._id}`)
      .set(bearer(tokens.admin))
      .send({ name: `${CROP_PREFIX} Renamed` })
      .expect(409);
    expect(res.body.message).toBe("A crop with this name already exists");
  });

  it("rejects an empty patch and an unknown id", async () => {
    const crop = await createCrop(`${CROP_PREFIX} Patch`);

    const empty = await supertest(app)
      .patch(`/api/crops/${crop._id}`)
      .set(bearer(tokens.admin))
      .send({})
      .expect(400);
    expect(empty.body.message).toBe("Validation failed");

    await supertest(app)
      .patch(`/api/crops/${new ObjectId().toHexString()}`)
      .set(bearer(tokens.admin))
      .send({ season: "Winter" })
      .expect(404);
  });
});

describe("crop deletion", () => {
  it("deletes a crop no batch references", async () => {
    const crop = await createCrop(`${CROP_PREFIX} Free`);

    await supertest(app)
      .delete(`/api/crops/${crop._id}`)
      .set(bearer(tokens.admin))
      .expect(200);

    await supertest(app).get(`/api/crops/${crop._id}`).expect(404);
    const items = await adminList();
    expect(items.some((item) => item._id === crop._id)).toBe(false);
  });

  it("refuses to delete a crop a batch references", async () => {
    const crop = await createCrop(`${CROP_PREFIX} Guarded`);
    const batchId = new ObjectId();
    await db.collection("batches").insertOne({
      _id: batchId,
      cropId: new ObjectId(crop._id),
      cropName: crop.name,
      title: BATCH_TITLE,
      description: "delete guard fixture",
      image: "https://example.com/batch.png",
      district: "Dhaka",
      category: "Fruit",
      harvestDate: new Date(Date.now() + 86_400_000),
      totalKg: 10,
      minOrderKg: 1,
      availableKg: 10,
      pricePerKg: 100,
      deliveryCharge: 0,
      operatorName: "S12 Operator",
      operatorEmail: `s12-operator-${stamp}@example.com`,
      farmName: "S12 Farm",
      status: "open",
      createdAt: new Date(),
    });

    const res = await supertest(app)
      .delete(`/api/crops/${crop._id}`)
      .set(bearer(tokens.admin))
      .expect(409);
    expect(res.body).toEqual({
      success: false,
      message: "Crop is referenced by a batch and cannot be deleted",
    });

    const items = await adminList();
    expect(items.some((item) => item._id === crop._id)).toBe(true);

    await db.collection("batches").deleteOne({ _id: batchId });
    await supertest(app)
      .delete(`/api/crops/${crop._id}`)
      .set(bearer(tokens.admin))
      .expect(200);
  });
});
