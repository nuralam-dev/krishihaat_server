import { Router } from "express";

import { requireAuth } from "../../middlewares/requireAuth.js";
import { requireVerifiedOperator } from "../../middlewares/requireVerifiedOperator.js";
import { validateRequest } from "../../middlewares/validateRequest.js";
import * as batchController from "./batch.controller.js";
import {
  createBatchSchema,
  idParamsSchema,
  updateBatchSchema,
} from "./batch.validation.js";

const router = Router();

router.post(
  "/",
  requireAuth,
  requireVerifiedOperator,
  validateRequest(createBatchSchema),
  batchController.createBatch,
);

router.patch(
  "/:id",
  requireAuth,
  requireVerifiedOperator,
  validateRequest(updateBatchSchema),
  batchController.updateBatch,
);

router.delete(
  "/:id",
  requireAuth,
  requireVerifiedOperator,
  validateRequest(idParamsSchema),
  batchController.deleteBatch,
);

export default router;
