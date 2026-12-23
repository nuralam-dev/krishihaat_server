import { describe, expect, it } from "vitest";
import supertest from "supertest";

import app from "./app.js";

// The catch-all at the bottom of app.ts answers with this exact body, so it
// doubles as the marker for "the wrong handler ran".
const notFoundBody = { success: false, message: "Route not found" };

describe("request routing", () => {
  it("collapses a duplicated leading slash before matching", async () => {
    // `//health` never matches `/health` in Express 5; without the
    // normalization middleware every `//api/auth/...` request - the Google
    // callback included - would fall through to the 404 below.
    const res = await supertest(app).get("//health");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      success: true,
      message: "KrishiHaat API is running",
    });
  });

  it("keeps the BetterAuth handler ahead of the catch-all 404", async () => {
    // BetterAuth owns everything under /api/auth and answers an unknown
    // endpoint itself (empty body). A "Route not found" here would mean the
    // catch-all ran first, which is what breaks the Google OAuth round trip.
    const res = await supertest(app).get("/api/auth/not-a-real-endpoint");

    expect(res.status).toBe(404);
    expect(res.text).not.toContain(notFoundBody.message);
  });

  it("serves the Google callback path from BetterAuth, not the 404", async () => {
    // Without a pending OAuth state BetterAuth fails the round trip and
    // redirects to the client's login page with the machine-readable code.
    // Reaching that redirect at all proves the callback route is wired to
    // BetterAuth instead of the catch-all 404.
    const res = await supertest(app).get("/api/auth/callback/google");

    expect(res.status).toBe(302);
    expect(res.headers.location).toMatch(/^https?:\/\/[^/]+\/login\?error=/);
    expect(res.text).not.toContain(notFoundBody.message);
  });

  it("leaves the bare /api/auth path to the catch-all 404", async () => {
    // BetterAuth exposes no endpoint at the bare basePath (it 404s with an
    // empty body), and no client requests it, so the JSON 404 is correct.
    const res = await supertest(app).get("/api/auth");

    expect(res.status).toBe(404);
    expect(res.body).toEqual(notFoundBody);
  });

  it("forwards BetterAuth's OAuth error code to the client login page", async () => {
    // `/api/auth/error` redirects to `/?error=<code>` in production. Serving
    // the JSON 404 there is what made a failed "Continue with Google" look
    // like a broken route instead of a sign-in error.
    const res = await supertest(app).get("/?error=state_not_found");

    expect(res.status).toBe(302);
    expect(res.headers.location).toMatch(
      /^https?:\/\/[^/]+\/login\?error=state_not_found$/,
    );
    expect(res.text).not.toContain(notFoundBody.message);
  });

  it("answers the bare API root", async () => {
    const res = await supertest(app).get("/");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      success: true,
      message: "KrishiHaat API",
      health: "/health",
    });
  });
});
