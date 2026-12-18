import { Router, urlencoded } from "express";

import {
  paymentCallback,
  paymentCallbackParseError,
} from "./payment-callback.controller.js";
import type { CallbackKind } from "./payment-callback.service.js";

const router = Router();
const form = urlencoded({
  extended: false,
  limit: "16kb",
  parameterLimit: 100,
});
for (const kind of [
  "success",
  "fail",
  "cancel",
  "ipn",
] satisfies CallbackKind[]) {
  router.post(
    `/${kind}`,
    form,
    paymentCallback(kind),
    paymentCallbackParseError(kind),
  );
}
export default router;
