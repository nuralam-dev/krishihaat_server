import { Router } from "express";

import { requireAuth } from "../../middlewares/requireAuth.js";
import { requireRole } from "../../middlewares/requireRole.js";
import { buyerDashboard, operatorDashboard } from "./dashboard.controller.js";

const router = Router();

router.get(
  "/operator",
  requireAuth,
  requireRole("operator"),
  operatorDashboard,
);

router.get(
  "/buyer",
  requireAuth,
  requireRole("user"),
  buyerDashboard,
);

export default router;
