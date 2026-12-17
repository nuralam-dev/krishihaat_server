import { Router } from "express";

import { requireRole } from "../../middlewares/requireRole.js";
import { validateRequest } from "../../middlewares/validateRequest.js";
import { createOrder } from "./order.controller.js";
import { createOrderSchema } from "./order.validation.js";

const router = Router();
router.post(
  "/",
  requireRole("user"),
  validateRequest(createOrderSchema),
  createOrder,
);
export default router;
