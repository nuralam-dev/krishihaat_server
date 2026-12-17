import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { once } from "node:events";
import type { Server } from "node:http";

import express from "express";
import type { ErrorRequestHandler, RequestHandler } from "express";
import supertest from "supertest";
import { ObjectId } from "mongodb";

import app from "../app.js";
import { auth } from "../lib/auth.js";
import { connectDatabase, db, mongoClient } from "../config/database.js";
import { env } from "../config/env.js";
import { requireAuth } from "./requireAuth.js";
import { requireRole } from "./requireRole.js";
import { requireVerifiedOperator } from "./requireVerifiedOperator.js";

const PASSWORD = "Passw0rd1";
const stamp = Date.now();

// Isolated fixtures: unique per run and removed again in afterAll.
const emails = {
  user: `s04-user-${stamp}@example.com`,
  operator: `s04-operator-${stamp}@example.com`,
  verified: `s04-verified-${stamp}@example.com`,
  admin: `s04-admin-${stamp}@example.com`,
};

type FixtureKey = keyof typeof emails;
const ids = {} as Record<FixtureKey, string>;

interface Tokens {
  user: string;
  userAsAdmin: string;
  adminStale: string;
  operator: string;
  verifiedStale: string;
  expired: string;
  wrongIssuer: string;
  wrongAudience: string;
  unknownUser: string;
}
const tokens = {} as Tokens;

async function signToken(
  payload: Record<string, unknown>,
  overrideOptions?: Record<string, unknown>,
): Promise<string> {
  const { token } = await auth.api.signJWT({
    body: { payload, overrideOptions },
  });
  return token;
}

// Exercises the middlewares over HTTP without adding routes to src/app.ts.
const ok: RequestHandler = (req, res) => {
  res
    .status(200)
    .json({ success: true, message: "ok", user: req.user ?? null });
};

const testApp = express();
testApp.get("/auth", requireAuth, ok);
testApp.get("/admin", requireAuth, requireRole("admin"), ok);
testApp.get("/role", requireRole("admin"), ok);
testApp.get("/operator", requireAuth, requireVerifiedOperator, ok);
testApp.get("/operator-role", requireVerifiedOperator, ok);

// Same contract as the central error handler in src/app.ts.
const errorHandler: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  res.status(500).json({ success: false, message: "Internal server error" });
};
testApp.use(errorHandler);

// The JWKS endpoint lives on the real app, so it has to listen on the origin
// BetterAuth signs its tokens with.
const origin = new URL(env.BETTER_AUTH_URL);
const port =
  origin.port !== ""
    ? Number(origin.port)
    : origin.protocol === "https:"
      ? 443
      : 80;

let server: Server | null = null;

function bearer(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

beforeAll(async () => {
  await connectDatabase();

  // Clear leftovers from an interrupted run before creating new fixtures.
  await db
    .collection("users")
    .deleteMany({ email: { $in: Object.values(emails) } });

  await auth.api.signUpEmail({
    body: { email: emails.user, password: PASSWORD, name: "S04 User" },
  });
  await auth.api.signUpEmail({
    body: {
      email: emails.operator,
      password: PASSWORD,
      name: "S04 Operator",
      role: "operator",
      farmName: "S04 Test Farm",
    },
  });
  await auth.api.signUpEmail({
    body: {
      email: emails.verified,
      password: PASSWORD,
      name: "S04 Verified",
      role: "operator",
      farmName: "S04 Test Farm",
    },
  });
  await auth.api.signUpEmail({
    body: { email: emails.admin, password: PASSWORD, name: "S04 Admin" },
  });

  // Role and verification are not writable through the auth API.
  await db
    .collection("users")
    .updateOne({ email: emails.verified }, { $set: { isVerified: true } });
  await db
    .collection("users")
    .updateOne({ email: emails.admin }, { $set: { role: "admin" } });

  for (const key of Object.keys(emails) as FixtureKey[]) {
    const doc = await db.collection("users").findOne({ email: emails[key] });
    if (!doc) throw new Error(`fixture ${key} was not created`);
    ids[key] = String(doc._id);
  }

  const now = Math.floor(Date.now() / 1000);
  tokens.user = await signToken({
    sub: ids.user,
    role: "user",
    isVerified: false,
    exp: now + 600,
  });
  tokens.userAsAdmin = await signToken({
    sub: ids.user,
    role: "admin",
    isVerified: false,
    exp: now + 600,
  });
  tokens.adminStale = await signToken({
    sub: ids.admin,
    role: "user",
    isVerified: false,
    exp: now + 600,
  });
  tokens.operator = await signToken({
    sub: ids.operator,
    role: "operator",
    isVerified: false,
    exp: now + 600,
  });
  tokens.verifiedStale = await signToken({
    sub: ids.verified,
    role: "user",
    isVerified: false,
    exp: now + 600,
  });
  tokens.expired = await signToken({ sub: ids.user, exp: now - 60 });
  tokens.wrongIssuer = await signToken(
    { sub: ids.user, exp: now + 600 },
    { jwt: { issuer: "https://evil.example" } },
  );
  tokens.wrongAudience = await signToken(
    { sub: ids.user, exp: now + 600 },
    { jwt: { audience: "https://evil.example" } },
  );
  tokens.unknownUser = await signToken({
    sub: new ObjectId().toHexString(),
    exp: now + 600,
  });

  try {
    server = app.listen(port);
    await once(server, "listening");
  } catch (error) {
    // Another instance already serves the auth routes on this port.
    if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
    server = null;
  }

  // Warm the JWKS cache so verification never races a key rotation.
  await supertest(testApp).get("/auth").set(bearer(tokens.user)).expect(200);
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  const userIds: ObjectId[] = [];
  for (const email of Object.values(emails)) {
    const doc = await db.collection("users").findOne({ email });
    if (doc) userIds.push(doc._id);
  }
  if (userIds.length > 0) {
    await db.collection("accounts").deleteMany({ userId: { $in: userIds } });
    await db.collection("sessions").deleteMany({ userId: { $in: userIds } });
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

describe("requireAuth", () => {
  it("rejects a request without an Authorization header", async () => {
    const res = await supertest(testApp).get("/auth").expect(401);
    expect(res.body).toEqual({
      success: false,
      message: "Authentication required",
    });
  });

  it.each([
    "Bearer",
    "Bearer not-a-jwt",
    "Bearer a.b.c",
    "Basic dXNlcjpwYXNz",
    "Bearer token extra",
  ])("rejects a malformed Authorization header (%s)", async (header) => {
    const res = await supertest(testApp)
      .get("/auth")
      .set("Authorization", header)
      .expect(401);
    expect(res.body.success).toBe(false);
  });

  it("rejects an expired JWT", async () => {
    const res = await supertest(testApp)
      .get("/auth")
      .set(bearer(tokens.expired))
      .expect(401);
    expect(res.body).toEqual({
      success: false,
      message: "Invalid or expired token",
    });
    expect(JSON.stringify(res.body)).not.toContain(tokens.expired);
  });

  it("rejects a JWT with a foreign issuer", async () => {
    await supertest(testApp)
      .get("/auth")
      .set(bearer(tokens.wrongIssuer))
      .expect(401);
  });

  it("rejects a JWT with a foreign audience", async () => {
    await supertest(testApp)
      .get("/auth")
      .set(bearer(tokens.wrongAudience))
      .expect(401);
  });

  it("rejects a JWT whose subject no longer exists", async () => {
    await supertest(testApp)
      .get("/auth")
      .set(bearer(tokens.unknownUser))
      .expect(401);
  });

  it("attaches the user loaded from the database", async () => {
    const res = await supertest(testApp)
      .get("/auth")
      .set(bearer(tokens.user))
      .expect(200);
    expect(res.body.user).toEqual({
      id: ids.user,
      email: emails.user,
      role: "user",
      isVerified: false,
    });
    expect(JSON.stringify(res.body)).not.toContain(tokens.user);
  });

  it("forwards database failures to the error handler", async () => {
    vi.spyOn(db, "collection").mockImplementationOnce(() => {
      throw new Error("database unavailable");
    });

    const res = await supertest(testApp)
      .get("/auth")
      .set(bearer(tokens.user))
      .expect(500);
    expect(res.body).toEqual({
      success: false,
      message: "Internal server error",
    });
    expect(JSON.stringify(res.body)).not.toContain("database unavailable");
  });
});

describe("requireRole", () => {
  it("rejects an unauthenticated request", async () => {
    const res = await supertest(testApp).get("/admin").expect(401);
    expect(res.body).toEqual({
      success: false,
      message: "Authentication required",
    });
  });

  it("rejects a role that is not allowed", async () => {
    const res = await supertest(testApp)
      .get("/admin")
      .set(bearer(tokens.user))
      .expect(403);
    expect(res.body).toEqual({ success: false, message: "Forbidden" });
  });

  it("accepts a role that is allowed", async () => {
    const res = await supertest(testApp)
      .get("/admin")
      .set(bearer(tokens.adminStale))
      .expect(200);
    expect(res.body.user.role).toBe("admin");
  });

  it("uses the current database role, not the JWT claim", async () => {
    // Token claims admin while the database still says user.
    await supertest(testApp)
      .get("/admin")
      .set(bearer(tokens.userAsAdmin))
      .expect(403);
    // Token claims user while the database says admin.
    await supertest(testApp)
      .get("/admin")
      .set(bearer(tokens.adminStale))
      .expect(200);
  });

  it("applies a role change made after the token was issued", async () => {
    await supertest(testApp).get("/admin").set(bearer(tokens.user)).expect(403);

    await db
      .collection("users")
      .updateOne({ email: emails.user }, { $set: { role: "admin" } });
    try {
      const res = await supertest(testApp)
        .get("/admin")
        .set(bearer(tokens.user))
        .expect(200);
      expect(res.body.user.role).toBe("admin");
    } finally {
      await db
        .collection("users")
        .updateOne({ email: emails.user }, { $set: { role: "user" } });
    }
  });

  it("authenticates the request when requireAuth did not run", async () => {
    await supertest(testApp).get("/role").expect(401);
    await supertest(testApp).get("/role").set(bearer(tokens.user)).expect(403);
    await supertest(testApp)
      .get("/role")
      .set(bearer(tokens.adminStale))
      .expect(200);
  });
});

describe("requireVerifiedOperator", () => {
  it("rejects an unauthenticated request", async () => {
    const res = await supertest(testApp).get("/operator").expect(401);
    expect(res.body).toEqual({
      success: false,
      message: "Authentication required",
    });
  });

  it("rejects a user who is not an operator", async () => {
    const res = await supertest(testApp)
      .get("/operator")
      .set(bearer(tokens.user))
      .expect(403);
    expect(res.body).toEqual({ success: false, message: "Forbidden" });
  });

  it("rejects an operator that is not verified", async () => {
    const res = await supertest(testApp)
      .get("/operator")
      .set(bearer(tokens.operator))
      .expect(403);
    expect(res.body).toEqual({ success: false, message: "Forbidden" });
  });

  it("accepts a verified operator using the database state", async () => {
    const res = await supertest(testApp)
      .get("/operator")
      .set(bearer(tokens.verifiedStale))
      .expect(200);
    expect(res.body.user).toEqual({
      id: ids.verified,
      email: emails.verified,
      role: "operator",
      isVerified: true,
    });
  });

  it("authenticates the request when requireAuth did not run", async () => {
    await supertest(testApp).get("/operator-role").expect(401);
    await supertest(testApp)
      .get("/operator-role")
      .set(bearer(tokens.operator))
      .expect(403);
    await supertest(testApp)
      .get("/operator-role")
      .set(bearer(tokens.verifiedStale))
      .expect(200);
  });
});
