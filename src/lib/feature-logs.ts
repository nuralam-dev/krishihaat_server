import type { RequestHandler } from "express";
import pino from "pino";

import { env } from "../config/env.js";
import { googleEnabled } from "./auth.js";

// Feature diagnostics are operator-facing: every field below is an env var
// name, a path, a status code or a provider error code. Secret values (client
// secret, Stripe keys, webhook secrets, OAuth codes and state) never appear.
const logger = pino({ name: "feature-status" });

function missingGoogleCredentials(): string[] {
  return [
    ...(env.GOOGLE_CLIENT_ID ? [] : ["GOOGLE_CLIENT_ID"]),
    ...(env.GOOGLE_CLIENT_SECRET ? [] : ["GOOGLE_CLIENT_SECRET"]),
  ];
}

function missingStripeCredentials(): string[] {
  return [
    ...(env.STRIPE_SECRET_KEY ? [] : ["STRIPE_SECRET_KEY"]),
    ...(env.STRIPE_WEBHOOK_SECRET ? [] : ["STRIPE_WEBHOOK_SECRET"]),
  ];
}

/**
 * Startup warning for the two optional integrations. Runs from `app.ts`
 * because Vercel imports that module without ever executing `server.ts`, so
 * logging only from the local entrypoint would leave production blind.
 *
 * Nothing here reads a credential value - only whether a variable is set.
 */
export function logFeatureStatus(): void {
  // Vitest imports `app.ts`; keep the suite output free of startup noise.
  if (env.NODE_ENV === "test") return;

  const stripeEnabled = env.STRIPE_CHECKOUT_ENABLED === true;
  const missingStripe = missingStripeCredentials();

  logger.info(
    {
      googleSignIn: googleEnabled,
      stripeCheckout: stripeEnabled && missingStripe.length === 0,
    },
    "Optional integration status",
  );

  if (!googleEnabled) {
    logger.warn(
      {
        feature: "google_sign_in",
        code: "GOOGLE_SIGN_IN_DISABLED",
        missing: missingGoogleCredentials(),
      },
      "Google sign-in is disabled: GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must both be set",
    );
  }

  if (!stripeEnabled) {
    logger.warn(
      { feature: "stripe_checkout", code: "STRIPE_CHECKOUT_DISABLED" },
      "Stripe checkout is disabled: set STRIPE_CHECKOUT_ENABLED=true (requires STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET)",
    );
  } else if (missingStripe.length > 0) {
    logger.warn(
      {
        feature: "stripe_checkout",
        code: "STRIPE_CHECKOUT_NOT_CONFIGURED",
        missing: missingStripe,
      },
      "Stripe checkout is enabled but incomplete: required credentials are missing",
    );
  }
}

const SOCIAL_SIGN_IN_PATH = "/api/auth/sign-in/social";
const GOOGLE_CALLBACK_PREFIX = "/api/auth/callback/google";

/**
 * Only the `error` query parameter of an OAuth error redirect survives: the
 * callback query can otherwise carry an authorization `code` or `state`, which
 * must never reach the logs.
 */
function oauthRedirectError(
  location: string | number | string[] | undefined,
): string | undefined {
  if (typeof location !== "string") return undefined;
  try {
    return new URL(location, env.CLIENT_URL).searchParams.get("error") ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * Warn when a Google sign-in attempt fails, without depending on BetterAuth's
 * own logging. Mounted ahead of the BetterAuth handler so the listener is
 * attached before the response is written; the query string is stripped
 * because it can contain OAuth codes, state and session tokens.
 */
export const authFeatureLog: RequestHandler = (req, res, next) => {
  // Mounted at /api/auth, so `req.path` is stripped to the remainder; the
  // original path (query removed) is what identifies the endpoint.
  const path = req.originalUrl.split("?", 1)[0] || "/";
  const isSocialSignIn = path === SOCIAL_SIGN_IN_PATH;
  const isGoogleCallback = path.startsWith(GOOGLE_CALLBACK_PREFIX);
  if (!isSocialSignIn && !isGoogleCallback) {
    next();
    return;
  }

  res.on("finish", () => {
    const status = res.statusCode;
    const oauthError =
      status >= 300 && status < 400
        ? oauthRedirectError(res.getHeader("location"))
        : undefined;
    // A failed OAuth round trip is reported as a redirect carrying `error=`,
    // not as a 4xx, so the redirect branch matters as much as the status.
    if (status < 400 && !oauthError) return;

    const disabled = isSocialSignIn && !googleEnabled;
    logger.warn(
      {
        feature: "google_sign_in",
        code: disabled
          ? "GOOGLE_SIGN_IN_DISABLED"
          : isSocialSignIn
            ? "GOOGLE_SIGN_IN_REJECTED"
            : "GOOGLE_OAUTH_CALLBACK_FAILED",
        status,
        path,
        ...(oauthError ? { oauthError } : {}),
        ...(disabled ? { missing: missingGoogleCredentials() } : {}),
      },
      disabled
        ? "Google sign-in rejected: GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not configured"
        : isSocialSignIn
          ? "Google sign-in request failed"
          : "Google OAuth callback failed",
    );
  });

  next();
};
