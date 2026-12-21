import type { ErrorRequestHandler, RequestHandler, Response } from "express";

import { paymentRedirectUrl } from "./payment-callback.http.js";
import { processPaymentCallback } from "./payment-callback.service.js";
import type {
  CallbackKind,
  CallbackResult,
} from "./payment-callback.service.js";
import { paymentCallbackSchema } from "./payment-callback.validation.js";

function redirect(res: Response, result?: CallbackResult) {
  const page =
    result?.outcome === "settled"
      ? "success"
      : result?.outcome === "failed"
        ? "fail"
        : result?.outcome === "cancelled"
          ? "cancel"
          : "pending";
  try {
    res.redirect(303, paymentRedirectUrl(page, result?.orderId));
  } catch {
    res
      .status(503)
      .json({
        success: false,
        message: "Client redirect configuration unavailable",
      });
  }
}

export function paymentCallback(kind: CallbackKind): RequestHandler {
  return async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const parsed = paymentCallbackSchema.safeParse(req.body);
    if (!parsed.success) {
      if (kind !== "ipn") {
        redirect(res);
        return;
      }
      res
        .status(400)
        .json({ success: false, message: "Invalid payment callback" });
      return;
    }
    try {
      const result = await processPaymentCallback(kind, parsed.data);
      if (kind !== "ipn") {
        redirect(res, result);
        return;
      }
      if (result.retryable) {
        res.setHeader("Retry-After", "30");
        res
          .status(503)
          .json({ success: false, message: "Payment verification pending" });
      } else if (result.rejected) {
        res
          .status(422)
          .json({
            success: false,
            message: "Payment callback verification failed",
          });
      } else {
        res
          .status(200)
          .json({
            success: true,
            data: { orderId: result.orderId, outcome: result.outcome },
          });
      }
    } catch (error) {
      if (kind !== "ipn") {
        redirect(res);
        return;
      }
      const notFound =
        error instanceof Error && "status" in error && error.status === 404;
      if (!notFound) res.setHeader("Retry-After", "30");
      res
        .status(notFound ? 404 : 503)
        .json({
          success: false,
          message: notFound
            ? "Checkout attempt not found"
            : "Payment verification pending",
        });
    }
  };
}

export function paymentCallbackParseError(
  kind: CallbackKind,
): ErrorRequestHandler {
  // Express only registers 4-arg functions as error handlers.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  return (_error, _req, res, _next) => {
    res.setHeader("Cache-Control", "no-store");
    if (kind !== "ipn") {
      redirect(res);
      return;
    }
    res
      .status(400)
      .json({ success: false, message: "Invalid payment callback" });
  };
}
