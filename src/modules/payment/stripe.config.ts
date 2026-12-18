import Stripe from "stripe";

import { env } from "../../config/env.js";

let stripeClient: Stripe | undefined;

// Constructing the client makes no API calls. Imports leave it uninitialized.
export function getStripeClient(): Stripe {
  if (!env.STRIPE_CHECKOUT_ENABLED) {
    throw new Error("Stripe checkout is disabled");
  }
  if (!env.STRIPE_SECRET_KEY || !env.STRIPE_WEBHOOK_SECRET) {
    throw new Error("Stripe checkout credentials are required");
  }
  stripeClient ??= new Stripe(env.STRIPE_SECRET_KEY);
  return stripeClient;
}
