import { Router } from "express";

import { requireAuth } from "../../middlewares/requireAuth.js";
import { requireRole } from "../../middlewares/requireRole.js";
import { requireVerifiedOperator } from "../../middlewares/requireVerifiedOperator.js";
import { validateRequest } from "../../middlewares/validateRequest.js";
import * as batchController from "./batch.controller.js";
import {
  batchDetailSchema,
  batchOrdersSchema,
  latestBatchesSchema,
  listBatchesSchema,
  myBatchesSchema,
  createBatchSchema,
  idParamsSchema,
  updateBatchSchema,
  updateStatusSchema,
} from "./batch.validation.js";

const router = Router();

router.get(
  "/",
  validateRequest(listBatchesSchema),
  batchController.listBatches,
);
router.get(
  "/latest",
  validateRequest(latestBatchesSchema),
  batchController.latestBatches,
);
router.get(
  "/my-batches",
  requireAuth,
  requireRole("operator"),
  validateRequest(myBatchesSchema),
  batchController.myBatches,
);
router.get(
  "/my-batches/:id",
  requireAuth,
  requireRole("operator"),
  validateRequest(batchDetailSchema),
  batchController.getMyBatch,
);
router.get(
  "/:id/orders",
  requireAuth,
  requireRole("operator"),
  validateRequest(batchOrdersSchema),
  batchController.batchOrders,
);
router.get(
  "/:id",
  validateRequest(batchDetailSchema),
  batchController.getBatch,
);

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

router.patch(
  "/:id/status",
  requireAuth,
  requireVerifiedOperator,
  validateRequest(updateStatusSchema),
  batchController.updateStatus,
);

export default router;
