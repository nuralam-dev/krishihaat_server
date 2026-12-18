import type { Request, Response } from "express";
import Stripe from "stripe";

import { env } from "../../config/env.js";
import { processStripeEvent } from "./stripe-settlement.service.js";

export async function stripeWebhook(
  req: Request,
  res: Response,
): Promise<void> {
  if (!env.STRIPE_WEBHOOK_SECRET) {
    res
      .status(503)
      .json({ success: false, message: "Stripe webhook is not configured" });
    return;
  }
  const signature = req.headers["stripe-signature"];
  let event: Stripe.Event;
  try {
    if (!Buffer.isBuffer(req.body) || typeof signature !== "string")
      throw new Error("Invalid webhook request");
    // Static verifier requires only the signing secret and remains available
    // when checkout creation is disabled. It performs no gateway calls.
    event = Stripe.webhooks.constructEvent(
      req.body,
      signature,
      env.STRIPE_WEBHOOK_SECRET,
    );
    if (event.livemode) throw new Error("Live event");
  } catch {
    res.status(400).json({ success: false, message: "Invalid Stripe webhook" });
    return;
  }
  try {
    await processStripeEvent(event);
    res.status(200).json({ success: true });
  } catch (error) {
    const invalid =
      error instanceof Error && "status" in error && error.status === 400;
    res.status(invalid ? 400 : 503).json({
      success: false,
      message: invalid
        ? "Invalid Stripe webhook"
        : "Stripe settlement requires retry",
    });
  }
}
