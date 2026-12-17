import type { Request, Response } from "express";

import * as batchService from "./batch.service.js";
import type {
  CreateBatchBody,
  IdParams,
  UpdateBatchBody,
  UpdateStatusBody,
} from "./batch.validation.js";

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

export async function updateBatch(req: Request, res: Response): Promise<void> {
  const email = req.user?.email;
  if (!email) {
    res
      .status(401)
      .json({ success: false, message: "Authentication required" });
    return;
  }

  const { params, body } = validated<{
    params: IdParams;
    body: UpdateBatchBody;
  }>(res);
  const batch = await batchService.updateBatch(params.id, email, body);
  res
    .status(200)
    .json({ success: true, message: "Batch updated", data: batch });
}

export async function deleteBatch(req: Request, res: Response): Promise<void> {
  const email = req.user?.email;
  if (!email) {
    res
      .status(401)
      .json({ success: false, message: "Authentication required" });
    return;
  }

  const { params } = validated<{ params: IdParams }>(res);
  await batchService.deleteBatch(params.id, email);
  res.status(200).json({ success: true, message: "Batch deleted", data: null });
}

export async function updateStatus(req: Request, res: Response): Promise<void> {
  const email = req.user?.email;
  if (!email) {
    res
      .status(401)
      .json({ success: false, message: "Authentication required" });
    return;
  }

  const { params, body } = validated<{
    params: IdParams;
    body: UpdateStatusBody;
  }>(res);
  const batch = await batchService.updateBatchStatus(
    params.id,
    email,
    body.status,
  );
  res
    .status(200)
    .json({ success: true, message: "Batch status updated", data: batch });
}
