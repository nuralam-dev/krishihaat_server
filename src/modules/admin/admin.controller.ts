import type { Request, Response } from "express";

import * as adminService from "./admin.service.js";
import type { AdminBatchesQuery, AdminPaymentsQuery } from "./admin.validation.js";

function validated<T>(res: Response): T {
  return res.locals.validated as T;
}

export async function adminStats(_req: Request, res: Response): Promise<void> {
  const data = await adminService.getAdminStats();
  res
    .status(200)
    .json({ success: true, message: "Admin stats retrieved", data });
}

export async function adminBatches(
  _req: Request,
  res: Response,
): Promise<void> {
  const { query } = validated<{ query: AdminBatchesQuery }>(res);
  const result = await adminService.listAllBatches(query);
  res
    .status(200)
    .json({ success: true, message: "Batches retrieved", ...result });
}

export async function adminPayments(
  _req: Request,
  res: Response,
): Promise<void> {
  const { query } = validated<{ query: AdminPaymentsQuery }>(res);
  const result = await adminService.listAllPayments(query);
  res
    .status(200)
    .json({ success: true, message: "Payments retrieved", ...result });
}
