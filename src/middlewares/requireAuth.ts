import type { RequestHandler, Response } from "express";
import { createRemoteJWKSet, errors as joseErrors, jwtVerify } from "jose";
import type { JWTPayload } from "jose";
import { ObjectId } from "mongodb";
import type { Document, WithId } from "mongodb";

import { db } from "../config/database.js";
import { env } from "../config/env.js";
import type { Role } from "../types/auth.js";

// BetterAuth's JWT plugin signs and verifies with issuer/audience set to the
// origin of the baseURL it is configured with in src/lib/auth.ts.
const issuer = new URL(env.BETTER_AUTH_URL).origin;

// BetterAuth serves its public keys at /api/auth/jwks; jose caches them in
// memory and refreshes when an unknown key shows up.
const jwks = createRemoteJWKSet(new URL("/api/auth/jwks", issuer));

// jose reports an unreachable or unparsable JWKS with these codes instead of a
// token-specific one. They are infrastructure failures, not bad tokens.
const jwksFailureCodes = new Set<string>([
  "ERR_JOSE_GENERIC",
  "ERR_JWKS_TIMEOUT",
]);

function isJwksFailure(error: unknown): boolean {
  return (
    !(error instanceof joseErrors.JOSEError) || jwksFailureCodes.has(error.code)
  );
}

// User ids are stored as MongoDB ObjectIds, so `sub` must be a 24-char hex id.
function toUserId(sub: string): ObjectId | null {
  return /^[0-9a-f]{24}$/i.test(sub) ? new ObjectId(sub) : null;
}

// Role and verification state always come from the database, never from the
// token, so revoked or granted access applies to the very next request.
function normalizeRole(value: unknown): Role {
  return value === "user" || value === "operator" || value === "admin"
    ? value
    : "user";
}

function unauthorized(res: Response, message: string): void {
  res.status(401).json({ success: false, message });
}

export const requireAuth: RequestHandler = async (req, res, next) => {
  const header = req.headers.authorization;
  if (!header) {
    unauthorized(res, "Authentication required");
    return;
  }

  const [scheme, token, ...rest] = header.split(" ");
  if (scheme !== "Bearer" || !token || rest.length > 0) {
    unauthorized(res, "Invalid or expired token");
    return;
  }

  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(token, jwks, { issuer, audience: issuer }));
  } catch (error) {
    if (isJwksFailure(error)) {
      next(error);
      return;
    }
    unauthorized(res, "Invalid or expired token");
    return;
  }

  const sub = payload.sub;
  const userId = sub ? toUserId(sub) : null;
  if (!sub || !userId) {
    unauthorized(res, "Invalid or expired token");
    return;
  }

  let record: WithId<Document> | null = null;
  try {
    record = await db.collection("users").findOne({ _id: userId });
  } catch (error) {
    next(error);
    return;
  }

  if (!record) {
    unauthorized(res, "Invalid or expired token");
    return;
  }

  req.user = {
    id: sub,
    email: typeof record.email === "string" ? record.email : "",
    role: normalizeRole(record.role),
    isVerified: record.isVerified === true,
  };
  // The record was just read; handlers such as getMe can reuse it instead of
  // issuing the same findOne a second time.
  req.authRecord = record;

  next();
};
