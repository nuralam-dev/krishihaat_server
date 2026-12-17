import { Router } from "express";

import { requireAuth } from "../../middlewares/requireAuth.js";
import { requireVerifiedOperator } from "../../middlewares/requireVerifiedOperator.js";
import { validateRequest } from "../../middlewares/validateRequest.js";
import * as batchController from "./batch.controller.js";
import { createBatchSchema } from "./batch.validation.js";

const router = Router();

router.post(
  "/",
  requireAuth,
  requireVerifiedOperator,
  validateRequest(createBatchSchema),
  batchController.createBatch,
);

export default router;
