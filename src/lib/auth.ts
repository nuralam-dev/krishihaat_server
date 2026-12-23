import { mongodbAdapter } from "@better-auth/mongo-adapter";
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { jwt } from "better-auth/plugins";

import { db, mongoClient } from "../config/database.js";
import { env } from "../config/env.js";

// Single source of truth for whether Google sign-in is configured; the
// startup and request diagnostics in `feature-logs.ts` read the same value so
// the two can never disagree.
export const googleEnabled = Boolean(
  env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET,
);

// The browser client is served from its own origin, so BetterAuth must trust
// it before it accepts the `Origin` header of the social sign-in request or
// the absolute callbackURL it redirects to after Google consent. Values are
// normalized to origins so a trailing slash in CLIENT_URL cannot make the
// comparison against the request origin fail.
export const clientOrigins = [
  ...new Set(
    [
      env.CLIENT_URL,
      "https://krishihaat-client-mu.vercel.app",
      "http://localhost:3000",
    ].map((value) => new URL(value).origin),
  ),
];

// A cookie can only be sent from `https://krishihaat-client-mu.vercel.app` to
// `https://krishihaat-server-rho.vercel.app` when it is marked
// `SameSite=None; Secure`. BetterAuth defaults to `SameSite=Lax`, which the
// browser silently drops on cross-site XHR, so login "succeeds" but
// `useSession` on the client stays empty. `SameSite=None` is rejected by
// browsers unless `Secure` is also set, so the two travel together, and
// `httpOnly` keeps the session cookie out of reach of page script.
const crossSiteCookies =
  env.NODE_ENV === "production" || env.BETTER_AUTH_URL.startsWith("https://");

// Registration accepts only `user` or `operator`. Anything else - `admin`
// included - is downgraded to `user`.
function normalizeRole(value: unknown): "user" | "operator" {
  return value === "operator" ? "operator" : "user";
}

function isValidPassword(password: unknown): boolean {
  return (
    typeof password === "string" &&
    password.length >= 6 &&
    /[A-Z]/.test(password) &&
    /[a-z]/.test(password)
  );
}

export const auth = betterAuth({
  baseURL: env.BETTER_AUTH_URL,
  secret: env.BETTER_AUTH_SECRET,
  trustedOrigins: clientOrigins,
  advanced: {
    // Spread over BetterAuth's per-cookie defaults (`secure`, `sameSite: "lax"`,
    // `httpOnly`) for every cookie it issues, so the session cookie survives the
    // cross-site hop in production. A plain `http://` BETTER_AUTH_URL (local
    // development) keeps the Lax default, where `SameSite=None` would be
    // rejected by the browser anyway.
    defaultCookieAttributes: crossSiteCookies
      ? { sameSite: "none", secure: true, httpOnly: true }
      : undefined,
  },
  database: mongodbAdapter(db, { client: mongoClient }),
  user: {
    // User collection name.
    modelName: "users",
    additionalFields: {
      role: { type: "string", defaultValue: "user" },
      phone: { type: "string", defaultValue: "" },
      district: { type: "string", defaultValue: "" },
      address: { type: "string", defaultValue: "" },
      farmName: { type: "string", defaultValue: "" },
      // Never writable from the client, on sign-up or on profile updates.
      isVerified: { type: "boolean", defaultValue: false, input: false },
    },
  },
  emailAndPassword: {
    enabled: true,
    // Minimum length everywhere a password is chosen; the case rules are
    // enforced below at registration.
    minPasswordLength: 6,
  },
  socialProviders: googleEnabled
    ? {
        google: {
          clientId: env.GOOGLE_CLIENT_ID,
          clientSecret: env.GOOGLE_CLIENT_SECRET,
        },
      }
    : undefined,
  hooks: {
    // Runs before every BetterAuth endpoint, so it only acts on the paths it
    // cares about. Values are read from (and written back to) the shared
    // body object, which the endpoint handler sees afterwards.
    before: createAuthMiddleware(async (ctx) => {
      const body = ctx.body as Record<string, unknown> | undefined;

      if (ctx.path === "/sign-up/email") {
        if (!isValidPassword(body?.password)) {
          throw new APIError("BAD_REQUEST", {
            message:
              "Password must be at least 6 characters and include both an uppercase and a lowercase letter",
          });
        }

        if (body) {
          body.role = normalizeRole(body.role);

          if (
            body.role === "operator" &&
            (typeof body.farmName !== "string" || body.farmName.trim() === "")
          ) {
            throw new APIError("BAD_REQUEST", {
              message: "farmName is required for operator registration",
            });
          }
        }
      }

      if (ctx.path === "/update-user" && body) {
        // Users cannot change their own role through profile updates.
        delete body.role;
      }
    }),
  },
  databaseHooks: {
    user: {
      // Last line of defence: whatever the request sent, the stored role is
      // only ever `user` or `operator`, and `isVerified` starts out false.
      create: {
        before: async (user) => {
          user.role = normalizeRole(user.role);
          user.isVerified = false;
        },
      },
      // Role and verification state are never part of a user update.
      update: {
        before: async (user) => {
          const record = user as Record<string, unknown>;
          delete record.role;
          delete record.isVerified;
        },
      },
    },
  },
  plugins: [jwt()],
});
