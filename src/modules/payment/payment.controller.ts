import type { Request, Response } from "express";

import * as paymentService from "./payment.service.js";
import type {
  MyPaymentsQuery,
  OperatorPaymentsQuery,
  PaymentResultParams,
} from "./payment.validation.js";
import { getPaymentResult } from "./payment-result.service.js";

export async function operatorPayments(
  req: Request,
  res: Response,
): Promise<void> {
  const email = req.user?.email;
  if (!email) {
    res
      .status(401)
      .json({ success: false, message: "Authentication required" });
    return;
  }

  const { query } = res.locals.validated as { query: OperatorPaymentsQuery };
  const result = await paymentService.listOperatorPayments(email, query);
  res.status(200).json({ success: true, ...result });
}

export async function paymentResult(
  req: Request,
  res: Response,
): Promise<void> {
  const email = req.user?.email;
  if (!email) {
    res
      .status(401)
      .json({ success: false, message: "Authentication required" });
    return;
  }
  const { params } = res.locals.validated as { params: PaymentResultParams };
  const data = await getPaymentResult(email, params.orderId);
  res.setHeader("Cache-Control", "no-store");
  res.status(200).json({ success: true, data });
}

export async function myPayments(
  req: Request,
  res: Response,
): Promise<void> {
  const email = req.user?.email;
  if (!email) {
    res.status(401).json({ success: false, message: "Authentication required" });
    return;
  }

  const { query } = res.locals.validated as { query: MyPaymentsQuery };
  const result = await paymentService.listBuyerPayments(email, query);
  res.status(200).json({ success: true, ...result });
}
