import { Router } from "express";

import { requireAuth } from "../../middlewares/requireAuth.js";
import { requireRole } from "../../middlewares/requireRole.js";
import { validateRequest } from "../../middlewares/validateRequest.js";
import { createOrder, myOrders, operatorOrders } from "./order.controller.js";
import { createOrderSchema, myOrdersSchema, operatorOrdersSchema } from "./order.validation.js";

const router = Router();
router.get(
  "/my-orders",
  requireAuth,
  requireRole("user"),
  validateRequest(myOrdersSchema),
  myOrders,
);
router.get(
  "/operator-orders",
  requireAuth,
  requireRole("operator"),
  validateRequest(operatorOrdersSchema),
  operatorOrders,
);
router.post(
  "/",
  requireRole("user"),
  validateRequest(createOrderSchema),
  createOrder,
);
export default router;
