import type { Request, Response } from "express";

import type {
  UpdateMeBody,
  VerificationBody,
  VerificationParams,
} from "./user.validation.js";
import * as userService from "./user.service.js";

function validated<T>(res: Response): T {
  return res.locals.validated as T;
}

export async function getMe(req: Request, res: Response): Promise<void> {
  const userId = req.user?.id;
  if (!userId) {
    res
      .status(401)
      .json({ success: false, message: "Authentication required" });
    return;
  }

  const user = await userService.getProfile(userId, req.authRecord);
  res
    .status(200)
    .json({ success: true, message: "Profile retrieved", data: user });
}

export async function updateMe(req: Request, res: Response): Promise<void> {
  const userId = req.user?.id;
  if (!userId) {
    res
      .status(401)
      .json({ success: false, message: "Authentication required" });
    return;
  }

  const { body } = validated<{ body: UpdateMeBody }>(res);
  const user = await userService.updateProfile(userId, body);
  res
    .status(200)
    .json({ success: true, message: "Profile updated", data: user });
}

export async function listUsers(_req: Request, res: Response): Promise<void> {
  const users = await userService.listUsers();
  res
    .status(200)
    .json({ success: true, message: "Users retrieved", data: users });
}

export async function setVerification(
  req: Request,
  res: Response,
): Promise<void> {
  const { params, body } = validated<{
    params: VerificationParams;
    body: VerificationBody;
  }>(res);

  const user = await userService.setVerification(params.id, body.isVerified);
  res
    .status(200)
    .json({ success: true, message: "Verification updated", data: user });
}
