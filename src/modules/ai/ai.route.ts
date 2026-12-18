import { Router } from "express";
import { rateLimit } from "express-rate-limit";

import { requireAuth } from "../../middlewares/requireAuth.js";
import { requireRole } from "../../middlewares/requireRole.js";
import { validateRequest } from "../../middlewares/validateRequest.js";
import { harvestAssistantController } from "./ai.controller.js";
import { harvestAssistantSchema } from "./ai.validation.js";

const router = Router();
const assistantLimiter = rateLimit({
  windowMs: 60_000,
  limit: 10,
  keyGenerator: (req) => req.user!.id,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { success: false, message: "Too many assistant requests. Please try again later" },
});

router.post(
  "/harvest-assistant",
  requireAuth,
  requireRole("user"),
  assistantLimiter,
  validateRequest(harvestAssistantSchema),
  harvestAssistantController,
);

export default router;
