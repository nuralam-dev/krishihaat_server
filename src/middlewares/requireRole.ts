import type { RequestHandler } from "express";

import type { Role } from "../types/auth.js";
import { requireAuth } from "./requireAuth.js";

export function requireRole(...allowedRoles: Role[]): RequestHandler {
  const guard: RequestHandler = (req, res, next) => {
    const role = req.user?.role;
    if (!role) {
      res
        .status(401)
        .json({ success: false, message: "Authentication required" });
      return;
    }
    if (!allowedRoles.includes(role)) {
      res.status(403).json({ success: false, message: "Forbidden" });
      return;
    }
    next();
  };

  // Authenticates first when the request did not pass through requireAuth.
  return (req, res, next) => {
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
}
