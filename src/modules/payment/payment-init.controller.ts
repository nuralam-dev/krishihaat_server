import type { Request, Response } from "express";

import { initOrderPayment } from "./payment-init.service.js";
import type { PaymentInitBody } from "./payment-init.validation.js";

export async function initPayment(req: Request, res: Response): Promise<void> {
  const email = req.user?.email;
  if (!email) {
    res
      .status(401)
      .json({ success: false, message: "Authentication required" });
    return;
  }
  const { body } = res.locals.validated as { body: PaymentInitBody };
  const data = await initOrderPayment(email, body.orderId);
  res.status(201).json({ success: true, data });
}
