import type { Request, Response } from "express";

// Permanent tombstone: configuration flags cannot re-enable this provider.
export function initPayment(_req: Request, res: Response): void {
  res.status(410).json({
    success: false,
    message:
      "SSLCommerz checkout has been retired. Use POST /api/payments/stripe/checkout.",
  });
}
