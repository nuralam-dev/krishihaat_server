import type { RequestHandler } from "express";

import { requireAuth } from "./requireAuth.js";

// Verified operators only: authenticated, right role, and approved by an admin.
export const requireVerifiedOperator: RequestHandler = (req, res, next) => {
  const guard: RequestHandler = (innerReq, innerRes, innerNext) => {
    const user = innerReq.user;
    if (!user) {
      innerRes
        .status(401)
        .json({ success: false, message: "Authentication required" });
      return;
    }
    if (user.role !== "operator" || !user.isVerified) {
      innerRes.status(403).json({ success: false, message: "Forbidden" });
      return;
    }
    innerNext();
  };

  // Authenticates first when the request did not pass through requireAuth.
  if (req.user) {
    guard(req, res, next);
    return;
  }
  requireAuth(req, res, (error) => {
    if (error) {
      next(error);
      return;
    }
    guard(req, res, next);
  });
};
