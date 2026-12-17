import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { once } from "node:events";
import type { Server } from "node:http";

import supertest from "supertest";
import { ObjectId } from "mongodb";

import { BANGLADESH_DISTRICTS } from "../../constants/districts.js";
import app from "../../app.js";
import { auth } from "../../lib/auth.js";
import { connectDatabase, db, mongoClient } from "../../config/database.js";
import { env } from "../../config/env.js";

const stamp = Date.now();
const emails = {
  admin: `s13-admin-${stamp}@example.com`,
  operator: `s13-operator-${stamp}@example.com`,
  user: `s13-user-${stamp}@example.com`,
};
type UserKey = keyof typeof emails;
const ids: Record<UserKey, string> = { admin: "", operator: "", user: "" };
const tokens: Record<UserKey, string> = { admin: "", operator: "", user: "" };

const SAFE_KEYS = [
  "address",
  "createdAt",
  "district",
  "email",
  "emailVerified",
  "farmName",
  "id",
  "image",
  "isVerified",
  "name",
  "phone",
  "role",
  "updatedAt",
];

function bearer(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

async function signToken(payload: Record<string, unknown>): Promise<string> {
  const { token } = await auth.api.signJWT({ body: { payload } });
  return token;
}

function me(token: string) {
  return supertest(app).get("/api/users/me").set(bearer(token));
}

function patchMe(token: string, body: Record<string, unknown>) {
  return supertest(app).patch("/api/users/me").set(bearer(token)).send(body);
}

function adminVerify(token: string, id: string, isVerified: boolean) {
  return supertest(app)
    .patch(`/api/admin/users/${id}/verification`)
    .set(bearer(token))
    .send({ isVerified });
}

let server: Server | null = null;

beforeAll(async () => {
  await connectDatabase();

  const stale = await db
    .collection("users")
    .find({ email: /^s13-/ }, { projection: { _id: 1 } })
    .toArray();
  if (stale.length > 0) {
    const staleIds = stale.map((doc) => doc._id);
    await db.collection("account").deleteMany({ userId: { $in: staleIds } });
    await db.collection("session").deleteMany({ userId: { $in: staleIds } });
    await db.collection("users").deleteMany({ _id: { $in: staleIds } });
  }

  await auth.api.signUpEmail({
    body: { email: emails.admin, password: "Passw0rd1", name: "S13 Admin" },
  });
  await auth.api.signUpEmail({
    body: {
      email: emails.operator,
      password: "Passw0rd1",
      name: "S13 Operator",
      role: "operator",
      farmName: "S13 Farm",
    },
  });
  await auth.api.signUpEmail({
    body: { email: emails.user, password: "Passw0rd1", name: "S13 User" },
  });
  // Roles are not writable through the auth API.
  await db
    .collection("users")
    .updateOne({ email: emails.admin }, { $set: { role: "admin" } });

  for (const key of ["admin", "operator", "user"] as const) {
    const doc = await db.collection("users").findOne({ email: emails[key] });
    if (!doc) throw new Error(`fixture ${key} was not created`);
    ids[key] = String(doc._id);
  }

  const now = Math.floor(Date.now() / 1000);
  for (const key of ["admin", "operator", "user"] as const) {
    tokens[key] = await signToken({
      sub: ids[key],
      role:
        key === "admin" ? "admin" : key === "operator" ? "operator" : "user",
      isVerified: false,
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
  await me(tokens.admin).expect(200);
});

afterAll(async () => {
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

describe("user RBAC", () => {
  it("requires authentication for the profile endpoints", async () => {
    const get = await supertest(app).get("/api/users/me").expect(401);
    expect(get.body).toEqual({
      success: false,
      message: "Authentication required",
    });

    await supertest(app)
      .patch("/api/users/me")
      .send({ name: "Nope" })
      .expect(401);
  });

  it("restricts the admin user list to admins", async () => {
    await supertest(app).get("/api/admin/users").expect(401);
    await supertest(app)
      .get("/api/admin/users")
      .set(bearer(tokens.user))
      .expect(403);
    await supertest(app)
      .get("/api/admin/users")
      .set(bearer(tokens.operator))
      .expect(403);

    const res = await supertest(app)
      .get("/api/admin/users")
      .set(bearer(tokens.admin))
      .expect(200);
    expect(Array.isArray(res.body.data)).toBe(true);
  });

  it("restricts verification changes to admins", async () => {
    await supertest(app)
      .patch(`/api/admin/users/${ids.operator}/verification`)
      .send({ isVerified: true })
      .expect(401);
    await adminVerify(tokens.user, ids.operator, true).expect(403);
    await adminVerify(tokens.operator, ids.operator, true).expect(403);
  });
});

describe("user profile", () => {
  it("returns only safe fields for the current user", async () => {
    const res = await me(tokens.admin).expect(200);
    expect(res.body.data.id).toBe(ids.admin);
    expect(res.body.data.email).toBe(emails.admin);
    expect(Object.keys(res.body.data).sort()).toEqual(SAFE_KEYS);
    expect(JSON.stringify(res.body)).not.toContain("password");
  });

  it("updates the editable profile fields", async () => {
    const res = await patchMe(tokens.user, {
      name: "S13 Renamed",
      phone: "01700000000",
      district: "Dhaka",
      address: "House 1, Road 1, Dhaka",
    }).expect(200);
    expect(res.body.data).toMatchObject({
      name: "S13 Renamed",
      phone: "01700000000",
      district: "Dhaka",
      address: "House 1, Road 1, Dhaka",
    });

    const again = await me(tokens.user).expect(200);
    expect(again.body.data.name).toBe("S13 Renamed");
  });

  it("rejects an unknown district", async () => {
    const res = await patchMe(tokens.user, { district: "Nowhere" }).expect(400);
    expect(res.body.message).toBe("Validation failed");
    expect(res.body.errors).toEqual([
      { path: "body.district", message: expect.any(String) },
    ]);
  });

  it("rejects an empty update", async () => {
    const res = await patchMe(tokens.user, {}).expect(400);
    expect(res.body.message).toBe("Validation failed");
  });

  it("allows farmName only for operators", async () => {
    const res = await patchMe(tokens.user, { farmName: "Not Mine" }).expect(
      400,
    );
    expect(res.body.message).toBe("Farm name can only be edited by operators");

    const ok = await patchMe(tokens.operator, {
      farmName: "S13 New Farm",
    }).expect(200);
    expect(ok.body.data.farmName).toBe("S13 New Farm");
  });
});

describe("user privilege escalation", () => {
  it("rejects a self role change", async () => {
    const res = await patchMe(tokens.user, { role: "admin" }).expect(400);
    expect(JSON.stringify(res.body)).toContain("role");

    const after = await me(tokens.user).expect(200);
    expect(after.body.data.role).toBe("user");
  });

  it("rejects a self verification change", async () => {
    const res = await patchMe(tokens.user, { isVerified: true }).expect(400);
    expect(JSON.stringify(res.body)).toContain("isVerified");

    const after = await me(tokens.user).expect(200);
    expect(after.body.data.isVerified).toBe(false);
  });

  it("rejects email and password changes", async () => {
    await patchMe(tokens.user, {
      email: `s13-other-${stamp}@example.com`,
    }).expect(400);
    await patchMe(tokens.user, { password: "NewPassw0rd" }).expect(400);

    const after = await me(tokens.user).expect(200);
    expect(after.body.data.email).toBe(emails.user);
  });

  it("refuses to verify a non-operator", async () => {
    const res = await adminVerify(tokens.admin, ids.user, true).expect(400);
    expect(res.body.message).toBe(
      "Only operators can be verified or unverified",
    );

    const after = await me(tokens.user).expect(200);
    expect(after.body.data.isVerified).toBe(false);
  });

  it("verifies and unverifies an operator", async () => {
    const verified = await adminVerify(tokens.admin, ids.operator, true).expect(
      200,
    );
    expect(verified.body.data.isVerified).toBe(true);

    const cleared = await adminVerify(tokens.admin, ids.operator, false).expect(
      200,
    );
    expect(cleared.body.data.isVerified).toBe(false);
  });

  it("rejects a malformed id and an unknown user", async () => {
    await adminVerify(tokens.admin, "not-an-id", true).expect(400);
    const res = await adminVerify(
      tokens.admin,
      new ObjectId().toHexString(),
      true,
    ).expect(404);
    expect(res.body).toEqual({ success: false, message: "User not found" });
  });
});

describe("districts constant", () => {
  it("defines exactly the 64 districts", () => {
    expect(BANGLADESH_DISTRICTS).toHaveLength(64);
    expect(new Set(BANGLADESH_DISTRICTS).size).toBe(64);
  });
});
