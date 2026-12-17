import { Router } from "express";

import { requireAuth } from "../../middlewares/requireAuth.js";
import { requireRole } from "../../middlewares/requireRole.js";
import { validateRequest } from "../../middlewares/validateRequest.js";
import * as userController from "./user.controller.js";
import { updateMeSchema, verificationSchema } from "./user.validation.js";

const userRouter = Router();

userRouter.get("/me", requireAuth, userController.getMe);

userRouter.patch(
  "/me",
  requireAuth,
  validateRequest(updateMeSchema),
  userController.updateMe,
);

const adminUserRouter = Router();

adminUserRouter.get(
  "/",
  requireAuth,
  requireRole("admin"),
  userController.listUsers,
);

adminUserRouter.patch(
  "/:id/verification",
  requireAuth,
  requireRole("admin"),
  validateRequest(verificationSchema),
  userController.setVerification,
);

export default userRouter;
export { adminUserRouter };
