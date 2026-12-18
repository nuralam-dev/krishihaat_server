import type { Request, Response } from "express";
import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const config = vi.hoisted(() => ({
  STRIPE_WEBHOOK_SECRET: "whsec_local_test",
  STRIPE_CHECKOUT_ENABLED: false,
}));
vi.mock("../../config/env.js", () => ({ env: config }));
vi.mock("./stripe-settlement.service.js", () => ({
  processStripeEvent: vi.fn(),
}));

import { stripeWebhook } from "./stripe-webhook.controller.js";
import { processStripeEvent } from "./stripe-settlement.service.js";

async function deliver(body: unknown, signature?: unknown) {
  let status = 200;
  let result: unknown;
  const req = {
    body,
    headers: { "stripe-signature": signature },
  } as unknown as Request;
  const res = {
    status(value: number) {
      status = value;
      return this;
    },
    json(value: unknown) {
      result = value;
      return this;
    },
  } as unknown as Response;
  await stripeWebhook(req, res);
  return { status, body: result };
}
function signed(livemode = false) {
  const payload = JSON.stringify({
    id: "evt_local",
    type: "checkout.session.completed",
    livemode,
    data: { object: { id: "cs_local" } },
  });
  return {
    body: Buffer.from(payload),
    header: Stripe.webhooks.generateTestHeaderString({
      payload,
      secret: config.STRIPE_WEBHOOK_SECRET,
    }),
  };
}
beforeEach(() => {
  config.STRIPE_WEBHOOK_SECRET = "whsec_local_test";
  vi.mocked(processStripeEvent)
    .mockReset()
    .mockResolvedValue({ outcome: "settled" });
});
afterEach(() => vi.restoreAllMocks());

describe("Stripe webhook signature boundary", () => {
  it("accepts signed raw bytes with checkout disabled and no JWT", async () => {
    const { body, header } = signed();
    expect(await deliver(body, header)).toEqual({
      status: 200,
      body: { success: true },
    });
    expect(processStripeEvent).toHaveBeenCalledOnce();
  });
  it("rejects missing, invalid, stale signatures and parsed or changed payloads", async () => {
    const { body, header } = signed();
    const stale = Stripe.webhooks.generateTestHeaderString({
      payload: body.toString(),
      secret: config.STRIPE_WEBHOOK_SECRET,
      timestamp: 1,
    });
    for (const [payload, signature] of [
      [body, undefined],
      [body, "bad"],
      [body, stale],
      [JSON.parse(body.toString()), header],
      [Buffer.from(body.toString() + " "), header],
    ])
      expect((await deliver(payload, signature)).status).toBe(400);
    expect(processStripeEvent).not.toHaveBeenCalled();
  });
  it("rejects correctly signed live events", async () => {
    const { body, header } = signed(true);
    expect((await deliver(body, header)).status).toBe(400);
    expect(processStripeEvent).not.toHaveBeenCalled();
  });
  it("returns 503 on settlement failure without leaking errors", async () => {
    const { body, header } = signed();
    vi.mocked(processStripeEvent).mockRejectedValueOnce(
      new Error("secret driver error"),
    );
    expect(await deliver(body, header)).toEqual({
      status: 503,
      body: { success: false, message: "Stripe settlement requires retry" },
    });
  });
  it("waits for durable processing before acknowledging", async () => {
    const { body, header } = signed();
    let finish!: () => void;
    vi.mocked(processStripeEvent).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ outcome: "settled" });
        }),
    );
    let acknowledged = false;
    const response = deliver(body, header).then((result) => {
      acknowledged = true;
      return result;
    });
    await Promise.resolve();
    expect(acknowledged).toBe(false);
    finish();
    expect((await response).status).toBe(200);
  });
  it("returns 503 when the signing secret is unavailable", async () => {
    config.STRIPE_WEBHOOK_SECRET = "";
    expect((await deliver(Buffer.from("{}"), "bad")).status).toBe(503);
  });
});
