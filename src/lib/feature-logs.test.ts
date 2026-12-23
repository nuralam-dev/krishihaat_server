import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import supertest from "supertest";

// Captured instead of written to stdout so assertions can prove that no
// credential value ever reaches a log line.
const logs = vi.hoisted(() => ({
  info: [] as unknown[],
  warn: [] as unknown[],
}));
vi.mock("pino", () => ({
  default: () => ({
    info: (...args: unknown[]) => logs.info.push(args),
    warn: (...args: unknown[]) => logs.warn.push(args),
  }),
}));

const flags = vi.hoisted(() => ({
  NODE_ENV: "development",
  CLIENT_URL: "http://localhost:3000",
  GOOGLE_CLIENT_ID: "",
  GOOGLE_CLIENT_SECRET: "",
  STRIPE_CHECKOUT_ENABLED: false,
  STRIPE_SECRET_KEY: "",
  STRIPE_WEBHOOK_SECRET: "",
}));
vi.mock("../config/env.js", () => ({ env: flags }));

// Derived exactly like the real module, so the flag tracks the mocked env.
vi.mock("./auth.js", () => ({
  get googleEnabled() {
    return Boolean(flags.GOOGLE_CLIENT_ID && flags.GOOGLE_CLIENT_SECRET);
  },
}));

import { authFeatureLog, logFeatureStatus } from "./feature-logs.js";

const SECRETS = [
  "sk_test_supersecret",
  "whsec_supersecret",
  "google-client-secret",
  "SECRET_AUTH_CODE",
  "SECRET_STATE",
];

function warnCalls(): { payload: Record<string, unknown>; message: string }[] {
  return logs.warn.map((entry) => {
    const [payload, message] = entry as [Record<string, unknown>, string];
    return { payload, message };
  });
}

function codes(): unknown[] {
  return warnCalls().map(({ payload }) => payload.code);
}

/** Every logged line, as JSON, must contain none of the credential strings. */
function expectNoSecrets(): void {
  const serialized = JSON.stringify(logs);
  for (const secret of SECRETS) expect(serialized).not.toContain(secret);
}

function reset(): void {
  logs.info.length = 0;
  logs.warn.length = 0;
  flags.NODE_ENV = "development";
  flags.GOOGLE_CLIENT_ID = "";
  flags.GOOGLE_CLIENT_SECRET = "";
  flags.STRIPE_CHECKOUT_ENABLED = false;
  flags.STRIPE_SECRET_KEY = "";
  flags.STRIPE_WEBHOOK_SECRET = "";
}

beforeEach(reset);

describe("logFeatureStatus", () => {
  it("warns with variable names only while both integrations are disabled", () => {
    logFeatureStatus();

    expect(codes()).toEqual([
      "GOOGLE_SIGN_IN_DISABLED",
      "STRIPE_CHECKOUT_DISABLED",
    ]);
    expect(warnCalls()[0].payload.missing).toEqual([
      "GOOGLE_CLIENT_ID",
      "GOOGLE_CLIENT_SECRET",
    ]);
    expect(logs.info).toHaveLength(1);
    expectNoSecrets();
  });

  it("stays quiet when both integrations are configured", () => {
    flags.GOOGLE_CLIENT_ID = "client-id";
    flags.GOOGLE_CLIENT_SECRET = "google-client-secret";
    flags.STRIPE_CHECKOUT_ENABLED = true;
    flags.STRIPE_SECRET_KEY = "sk_test_supersecret";
    flags.STRIPE_WEBHOOK_SECRET = "whsec_supersecret";

    logFeatureStatus();

    expect(logs.warn).toHaveLength(0);
    expect(logs.info).toHaveLength(1);
    expectNoSecrets();
  });

  it("names the missing credential when checkout is enabled without it", () => {
    flags.GOOGLE_CLIENT_ID = "client-id";
    flags.GOOGLE_CLIENT_SECRET = "google-client-secret";
    flags.STRIPE_CHECKOUT_ENABLED = true;
    flags.STRIPE_WEBHOOK_SECRET = "whsec_supersecret";

    logFeatureStatus();

    expect(codes()).toEqual(["STRIPE_CHECKOUT_NOT_CONFIGURED"]);
    expect(warnCalls()[0].payload.missing).toEqual(["STRIPE_SECRET_KEY"]);
    expectNoSecrets();
  });

  it("stays quiet in the test environment", () => {
    flags.NODE_ENV = "test";

    logFeatureStatus();

    expect(logs.info).toHaveLength(0);
    expect(logs.warn).toHaveLength(0);
  });
});

async function post(path: string, status: number) {
  const app = express();
  app.use("/api/auth", authFeatureLog);
  app.all("/api/auth/*splat", (_req, res) => res.status(status).json({}));
  return supertest(app).post(path);
}

describe("authFeatureLog", () => {
  it("warns when social sign-in is rejected while Google is unconfigured", async () => {
    await post("/api/auth/sign-in/social", 404);

    expect(codes()).toEqual(["GOOGLE_SIGN_IN_DISABLED"]);
    expect(warnCalls()[0].payload).toMatchObject({
      status: 404,
      path: "/api/auth/sign-in/social",
      missing: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
    });
  });

  it("warns without blaming configuration when Google is configured", async () => {
    flags.GOOGLE_CLIENT_ID = "client-id";
    flags.GOOGLE_CLIENT_SECRET = "google-client-secret";

    await post("/api/auth/sign-in/social", 404);

    expect(codes()).toEqual(["GOOGLE_SIGN_IN_REJECTED"]);
    expect(warnCalls()[0].payload).not.toHaveProperty("missing");
  });

  it("logs only the error code of a failed OAuth redirect", async () => {
    const app = express();
    app.use("/api/auth", authFeatureLog);
    app.get("/api/auth/callback/google", (_req, res) => {
      res.redirect(
        302,
        "http://localhost:3000/login?error=state_not_found&code=SECRET_AUTH_CODE&state=SECRET_STATE",
      );
    });

    await supertest(app).get("/api/auth/callback/google");

    expect(codes()).toEqual(["GOOGLE_OAUTH_CALLBACK_FAILED"]);
    expect(warnCalls()[0].payload).toMatchObject({
      status: 302,
      path: "/api/auth/callback/google",
      oauthError: "state_not_found",
    });
    expectNoSecrets();
  });

  it("stays silent for a successful sign-in and callback", async () => {
    const app = express();
    app.use("/api/auth", authFeatureLog);
    app.all("/api/auth/*splat", (_req, res) => res.status(200).json({}));
    app.get("/api/auth/callback/google", (_req, res) =>
      res.redirect(302, "http://localhost:3000/dashboard"),
    );

    await supertest(app).post("/api/auth/sign-in/social");
    await supertest(app).get("/api/auth/callback/google");

    expect(logs.warn).toHaveLength(0);
  });

  it("ignores failures outside the social sign-in endpoints", async () => {
    await post("/api/auth/get-session", 401);

    expect(logs.warn).toHaveLength(0);
  });
});
