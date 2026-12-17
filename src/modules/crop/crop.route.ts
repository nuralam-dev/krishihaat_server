import { Router } from "express";

import { requireAuth } from "../../middlewares/requireAuth.js";
import { requireRole } from "../../middlewares/requireRole.js";
import { validateRequest } from "../../middlewares/validateRequest.js";
import * as cropController from "./crop.controller.js";
import {
  createCropSchema,
  idParamsSchema,
  updateCropSchema,
} from "./crop.validation.js";

const router = Router();

// Registered before "/:id" so "admin" is not read as a crop id.
router.get(
  "/admin",
  requireAuth,
  requireRole("admin"),
  cropController.listCropsAdmin,
);

router.get("/", cropController.listCrops);

router.get("/:id", validateRequest(idParamsSchema), cropController.getCrop);

router.post(
  "/",
  requireAuth,
  requireRole("admin"),
  validateRequest(createCropSchema),
  cropController.createCrop,
);

router.patch(
  "/:id",
  requireAuth,
  requireRole("admin"),
  validateRequest(updateCropSchema),
  cropController.updateCrop,
);

router.delete(
  "/:id",
  requireAuth,
  requireRole("admin"),
  validateRequest(idParamsSchema),
  cropController.deleteCrop,
);

export default router;
