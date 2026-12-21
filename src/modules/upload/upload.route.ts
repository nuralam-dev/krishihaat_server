import { Router } from "express";
import type { RequestHandler } from "express";
import multer from "multer";

import { requireAuth } from "../../middlewares/requireAuth.js";
import { requireVerifiedOperator } from "../../middlewares/requireVerifiedOperator.js";
import { createImage } from "./upload.controller.js";
import { MAX_IMAGE_BYTES } from "./upload.validation.js";

const parseImage = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 0, parts: 2 },
}).single("image");

const receiveImage: RequestHandler = (req, res, next) => {
  if (!req.is("multipart/form-data")) {
    res
      .status(400)
      .json({
        success: false,
        message: "Expected multipart/form-data with one image file",
      });
    return;
  }
  parseImage(req, res, (error: unknown) => {
    if (error) {
      const oversized =
        error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE";
      res.status(oversized ? 413 : 400).json({
        success: false,
        message: oversized
          ? "Image must not exceed 5 MB"
          : "Invalid image upload; provide one file in the image field",
      });
      return;
    }
    next();
  });
};

const router = Router();
// Batch images stay operator-only.
router.post(
  "/image",
  requireAuth,
  requireVerifiedOperator,
  receiveImage,
  createImage,
);

// Profile photos: any signed-in account (buyers included) uploads through the
// same hardened pipeline; the returned URL is saved via PATCH /api/users/me.
router.post(
  "/profile-image",
  requireAuth,
  receiveImage,
  createImage,
);

export default router;
