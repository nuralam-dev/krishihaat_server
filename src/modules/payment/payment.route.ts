import { Router } from "express";

import { requireAuth } from "../../middlewares/requireAuth.js";
import { requireRole } from "../../middlewares/requireRole.js";
import { validateRequest } from "../../middlewares/validateRequest.js";
import { operatorPayments } from "./payment.controller.js";
import { operatorPaymentsSchema } from "./payment.validation.js";

const router = Router();

router.get(
  "/operator-payments",
  requireAuth,
  requireRole("operator"),
  validateRequest(operatorPaymentsSchema),
  operatorPayments,
);

export default router;
