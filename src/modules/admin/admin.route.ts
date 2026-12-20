import { Router } from "express";

import { requireAuth } from "../../middlewares/requireAuth.js";
import { requireRole } from "../../middlewares/requireRole.js";
import { validateRequest } from "../../middlewares/validateRequest.js";
import * as adminController from "./admin.controller.js";
import {
  adminBatchesSchema,
  adminPaymentsSchema,
  adminStatsSchema,
} from "./admin.validation.js";

const router = Router();

// Admin-only read APIs: 401 without a valid token, 403 for other roles.
router.get(
  "/stats",
  requireAuth,
  requireRole("admin"),
  validateRequest(adminStatsSchema),
  adminController.adminStats,
);

router.get(
  "/batches",
  requireAuth,
  requireRole("admin"),
  validateRequest(adminBatchesSchema),
  adminController.adminBatches,
);

router.get(
  "/payments",
  requireAuth,
  requireRole("admin"),
  validateRequest(adminPaymentsSchema),
  adminController.adminPayments,
);

export default router;
