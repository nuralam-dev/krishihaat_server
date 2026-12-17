import type { Request, Response } from "express";

import * as batchService from "./batch.service.js";
import type { CreateBatchBody } from "./batch.validation.js";

function validated<T>(res: Response): T {
  return res.locals.validated as T;
}

export async function createBatch(req: Request, res: Response): Promise<void> {
  const userId = req.user?.id;
  if (!userId) {
    res
      .status(401)
      .json({ success: false, message: "Authentication required" });
    return;
  }

  const { body } = validated<{ body: CreateBatchBody }>(res);
  const batch = await batchService.createBatch(userId, body);
  res
    .status(201)
    .json({ success: true, message: "Batch created", data: batch });
}
