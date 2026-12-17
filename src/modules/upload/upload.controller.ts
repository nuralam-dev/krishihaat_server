import type { RequestHandler } from "express";

import { uploadImage, UploadError } from "./upload.service.js";
import { hasValidImageSignature } from "./upload.validation.js";

export const createImage: RequestHandler = async (req, res, next) => {
  if (!req.file) {
    res
      .status(400)
      .json({ success: false, message: "An image file is required" });
    return;
  }
  if (!hasValidImageSignature(req.file)) {
    res
      .status(400)
      .json({
        success: false,
        message: "Only valid JPEG, PNG or WebP images are allowed",
      });
    return;
  }

  try {
    const url = await uploadImage(req.file.buffer);
    res.status(201).json({ success: true, data: { url } });
  } catch (error) {
    if (error instanceof UploadError) {
      res.status(error.status).json({ success: false, message: error.message });
      return;
    }
    next(error);
  }
};
