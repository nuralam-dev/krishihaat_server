import type { Request, Response } from "express";

import * as cropService from "./crop.service.js";
import type {
  CreateCropBody,
  IdParams,
  UpdateCropBody,
} from "./crop.validation.js";

function validated<T>(res: Response): T {
  return res.locals.validated as T;
}

export async function listCrops(_req: Request, res: Response): Promise<void> {
  const crops = await cropService.listActiveCrops();
  res
    .status(200)
    .json({ success: true, message: "Crops retrieved", data: crops });
}

export async function listCropsAdmin(
  _req: Request,
  res: Response,
): Promise<void> {
  const crops = await cropService.listAllCrops();
  res
    .status(200)
    .json({ success: true, message: "Crops retrieved", data: crops });
}

export async function getCrop(req: Request, res: Response): Promise<void> {
  const { params } = validated<{ params: IdParams }>(res);
  const crop = await cropService.getCrop(params.id, true);
  res
    .status(200)
    .json({ success: true, message: "Crop retrieved", data: crop });
}

export async function createCrop(req: Request, res: Response): Promise<void> {
  const { body } = validated<{ body: CreateCropBody }>(res);
  const crop = await cropService.createCrop(body);
  res.status(201).json({ success: true, message: "Crop created", data: crop });
}

export async function updateCrop(req: Request, res: Response): Promise<void> {
  const { params, body } = validated<{
    params: IdParams;
    body: UpdateCropBody;
  }>(res);
  const crop = await cropService.updateCrop(params.id, body);
  res.status(200).json({ success: true, message: "Crop updated", data: crop });
}

export async function deleteCrop(req: Request, res: Response): Promise<void> {
  const { params } = validated<{ params: IdParams }>(res);
  await cropService.deleteCrop(params.id);
  res.status(200).json({ success: true, message: "Crop deleted" });
}
