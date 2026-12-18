import { Router } from "express";

import { requireAuth } from "../../middlewares/requireAuth.js";
import { requireRole } from "../../middlewares/requireRole.js";
import { validateRequest } from "../../middlewares/validateRequest.js";
import {
  myPayments,
  operatorPayments,
  paymentResult,
} from "./payment.controller.js";
import {
  myPaymentsSchema,
  operatorPaymentsSchema,
  paymentResultSchema,
} from "./payment.validation.js";
import { initPayment } from "./payment-init.controller.js";
import { paymentInitSchema } from "./payment-init.validation.js";
import paymentCallbackRouter from "./payment-callback.route.js";

import { stripeCheckout } from "./stripe-checkout.controller.js";

const router = Router();

// Gateway callbacks authenticate through server-side provider verification.
router.use(paymentCallbackRouter);

router.get(
  "/result/:orderId",
  requireAuth,
  requireRole("user"),
  validateRequest(paymentResultSchema),
  paymentResult,
);

router.post(
  "/stripe/checkout",
  requireAuth,
  requireRole("user"),
  validateRequest(paymentInitSchema),
  stripeCheckout,
);

router.post(
  "/init",
  requireAuth,
  requireRole("user"),
  validateRequest(paymentInitSchema),
  initPayment,
);

router.get(
  "/my-payments",
  requireAuth,
  requireRole("user"),
  validateRequest(myPaymentsSchema),
  myPayments,
);

router.get(
  "/operator-payments",
  requireAuth,
  requireRole("operator"),
  validateRequest(operatorPaymentsSchema),
  operatorPayments,
);

export default router;
