import mongoose from "mongoose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";

const flags = vi.hoisted(() => ({
  STRIPE_CHECKOUT_ENABLED: true,
  CLIENT_URL: "http://localhost:3000",
}));
const retrieveSession = vi.hoisted(() => vi.fn());
const settleEvent = vi.hoisted(() => vi.fn());

vi.mock("./stripe.config.js", () => ({
  getStripeClient: () => ({
    checkout: { sessions: { retrieve: retrieveSession } },
  }),
}));
vi.mock("../../config/env.js", () => ({ env: flags }));
vi.mock("./stripe-settlement.service.js", () => ({
  processStripeEvent: settleEvent,
}));

import {
  CheckoutAttempt,
  type ICheckoutAttempt,
} from "./checkout-attempt.model.js";
import { recoverStripeCheckoutAttempt } from "./stripe-checkout.service.js";

const orderId = "507f1f77bcf86cd799439011";
const sessionId = "cs_test_recovery0001";
const attemptId = "attempt-0001";

const records = new Map<string, ICheckoutAttempt>();
let raceLoses = false;

function makeAttempt(patch: Partial<ICheckoutAttempt> = {}): ICheckoutAttempt {
  return {
    _id: new mongoose.Types.ObjectId(orderId),
    provider: "stripe",
    attemptId,
    sessionId: undefined,
    buyerEmail: "buyer@example.com",
    tranId: attemptId,
    amount: 125.5,
    currency: "BDT",
    state: "uncertain",
    createdAt: new Date(),
    updatedAt: new Date(),
    ...patch,
  };
}

function stripeSession(patch: Record<string, unknown> = {}) {
  return {
    id: sessionId,
    object: "checkout.session",
    mode: "payment",
    status: "open",
    payment_status: "unpaid",
    livemode: false,
    currency: "bdt",
    amount_total: 12550,
    expires_at: Math.floor(Date.now() / 1000) + 1800,
    url: `https://checkout.stripe.com/g/pay/${sessionId}`,
    metadata: { orderId, attemptId },
    payment_intent: null,
    ...patch,
  } as unknown as Stripe.Checkout.Session;
}

function matches(
  record: ICheckoutAttempt,
  filter: Record<string, unknown>,
): boolean {
  if (String(record._id) !== String(filter._id)) return false;
  if (filter.tranId !== undefined && record.tranId !== filter.tranId)
    return false;
  if (filter.state !== undefined && record.state !== filter.state) return false;
  if (filter.provider !== undefined && record.provider !== filter.provider)
    return false;
  if (Array.isArray(filter.$or)) {
    const hit = (filter.$or as Record<string, unknown>[]).some((clause) =>
      Object.entries(clause).every(([key, value]) =>
        value === null
          ? (record as unknown as Record<string, unknown>)[key] == null
          : (record as unknown as Record<string, unknown>)[key] === value,
      ),
    );
    if (!hit) return false;
  }
  return true;
}

beforeEach(() => {
  records.clear();
  raceLoses = false;
  retrieveSession.mockReset().mockResolvedValue(stripeSession());
  settleEvent.mockReset().mockResolvedValue({ outcome: "settled" });
  records.set(orderId, makeAttempt());

  vi.spyOn(CheckoutAttempt, "findOne").mockImplementation(((filter: {
    _id: mongoose.Types.ObjectId;
  }) => ({
    lean: async () => records.get(String(filter._id)) ?? null,
  })) as never);

  vi.spyOn(CheckoutAttempt, "updateOne").mockImplementation((async (
    filter: Record<string, unknown>,
    update: {
      $set?: Record<string, unknown>;
      $unset?: Record<string, unknown>;
    },
  ) => {
    // Simulates a concurrent webhook or operator winning the same claim.
    if (raceLoses) {
      raceLoses = false;
      return { matchedCount: 0 };
    }
    const record = records.get(String(filter._id));
    if (!record || !matches(record, filter)) return { matchedCount: 0 };
    if (update.$set) Object.assign(record, update.$set);
    if (update.$unset) {
      for (const key of Object.keys(update.$unset)) {
        delete (record as unknown as Record<string, unknown>)[key];
      }
    }
    return { matchedCount: 1 };
  }) as never);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("recoverStripeCheckoutAttempt", () => {
  it("validates orderId and sessionId before touching Stripe", async () => {
    await expect(
      recoverStripeCheckoutAttempt({
        orderId: "not-an-id",
        sessionId,
        apply: false,
      }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      recoverStripeCheckoutAttempt({
        orderId,
        sessionId: "../../etc/passwd",
        apply: false,
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(retrieveSession).not.toHaveBeenCalled();
    expect(CheckoutAttempt.updateOne).not.toHaveBeenCalled();
  });

  it("never reads or writes anything for a non-uncertain attempt", async () => {
    records.set(orderId, makeAttempt({ state: "settled" }));
    const result = await recoverStripeCheckoutAttempt({
      orderId,
      sessionId,
      apply: true,
    });
    expect(result).toMatchObject({
      action: "no_change",
      applied: false,
      reason: "attempt_state_settled",
    });
    expect(retrieveSession).not.toHaveBeenCalled();
    expect(CheckoutAttempt.updateOne).not.toHaveBeenCalled();
  });

  it("maps a Stripe retrieval failure to a sanitized error", async () => {
    retrieveSession.mockRejectedValueOnce(new Error("network down"));
    await expect(
      recoverStripeCheckoutAttempt({ orderId, sessionId, apply: true }),
    ).rejects.toMatchObject({ status: 502 });
    expect(CheckoutAttempt.updateOne).not.toHaveBeenCalled();
  });

  it("reports an open session in dry-run without writing", async () => {
    const before = { ...records.get(orderId)! };
    const result = await recoverStripeCheckoutAttempt({
      orderId,
      sessionId,
      apply: false,
    });
    expect(result).toMatchObject({
      action: "restore_checkout",
      applied: false,
      reason: "session_open",
    });
    expect(CheckoutAttempt.updateOne).not.toHaveBeenCalled();
    expect(records.get(orderId)).toEqual(before);
  });

  it("restores the existing checkout url with a conditional update", async () => {
    const result = await recoverStripeCheckoutAttempt({
      orderId,
      sessionId,
      apply: true,
    });
    expect(result).toMatchObject({
      action: "restore_checkout",
      applied: true,
      reason: "session_open",
    });
    expect(records.get(orderId)).toMatchObject({
      state: "ready",
      sessionId,
      gatewayUrl: `https://checkout.stripe.com/g/pay/${sessionId}`,
    });
    expect(records.get(orderId)!.reusableUntil!.getTime()).toBeGreaterThan(
      Date.now(),
    );
    expect(settleEvent).not.toHaveBeenCalled();
  });

  it("reuses the verified atomic settlement for a paid session", async () => {
    retrieveSession.mockResolvedValue(
      stripeSession({
        status: "complete",
        payment_status: "paid",
        payment_intent: "pi_test_recovery",
      }),
    );
    let sessionIdAtSettle: string | undefined;
    settleEvent.mockImplementation(async (event: Stripe.Event) => {
      // Settlement only finds the attempt if the id was persisted first.
      sessionIdAtSettle = records.get(orderId)?.sessionId;
      expect(event.type).toBe("checkout.session.completed");
      expect(event.livemode).toBe(false);
      expect((event.data.object as Stripe.Checkout.Session).id).toBe(sessionId);
      return { outcome: "settled" };
    });

    const result = await recoverStripeCheckoutAttempt({
      orderId,
      sessionId,
      apply: true,
    });
    expect(result).toMatchObject({
      action: "settle_payment",
      applied: true,
      reason: "settlement_settled",
    });
    expect(sessionIdAtSettle).toBe(sessionId);
    expect(settleEvent).toHaveBeenCalledTimes(1);
    expect(records.get(orderId)).toMatchObject({
      sessionId,
      paymentIntentId: "pi_test_recovery",
    });
  });

  it("never calls settlement in dry-run for a paid session", async () => {
    retrieveSession.mockResolvedValue(
      stripeSession({ status: "complete", payment_status: "paid" }),
    );
    const result = await recoverStripeCheckoutAttempt({
      orderId,
      sessionId,
      apply: false,
    });
    expect(result).toMatchObject({
      action: "settle_payment",
      applied: false,
      reason: "session_paid",
    });
    expect(settleEvent).not.toHaveBeenCalled();
    expect(CheckoutAttempt.updateOne).not.toHaveBeenCalled();
  });

  it("releases an expired unpaid claim for a fresh checkout", async () => {
    retrieveSession.mockResolvedValue(
      stripeSession({ status: "expired", url: null, expires_at: 1 }),
    );
    records.set(
      orderId,
      makeAttempt({
        gatewayUrl: "https://checkout.stripe.com/g/pay/stale",
        reusableUntil: new Date(Date.now() + 60_000),
      }),
    );
    const result = await recoverStripeCheckoutAttempt({
      orderId,
      sessionId,
      apply: true,
    });
    expect(result).toMatchObject({
      action: "release_claim",
      applied: true,
      reason: "session_expired",
    });
    expect(records.get(orderId)).toMatchObject({ state: "rejected" });
    expect(records.get(orderId)!.gatewayUrl).toBeUndefined();
    expect(records.get(orderId)!.reusableUntil).toBeUndefined();
    // Evidence stays for audit; the next claim clears it.
    expect(records.get(orderId)!.sessionId).toBe(sessionId);
    expect(settleEvent).not.toHaveBeenCalled();
  });

  it.each([
    { patch: { amount_total: 99999 }, reason: "amount_mismatch" },
    { patch: { livemode: true }, reason: "validation_mismatch" },
    {
      patch: { metadata: { orderId: "000000000000000000000000", attemptId } },
      reason: "transaction_mismatch",
    },
    { patch: { currency: "usd" }, reason: "currency_mismatch" },
  ])(
    "flags $reason instead of touching money",
    async ({ patch, reason }) => {
      retrieveSession.mockResolvedValue(stripeSession(patch));
      const result = await recoverStripeCheckoutAttempt({
        orderId,
        sessionId,
        apply: true,
      });
      expect(result).toMatchObject({
        action: "manual_review",
        applied: true,
        reason,
      });
      expect(records.get(orderId)).toMatchObject({
        state: "review",
        settlementOutcome: "manual_review",
        settlementReason: reason,
      });
      expect(settleEvent).not.toHaveBeenCalled();
    },
  );

  it("keeps a mismatched attempt untouched in dry-run", async () => {
    retrieveSession.mockResolvedValue(stripeSession({ amount_total: 1 }));
    const result = await recoverStripeCheckoutAttempt({
      orderId,
      sessionId,
      apply: false,
    });
    expect(result).toMatchObject({
      action: "manual_review",
      applied: false,
      reason: "amount_mismatch",
    });
    expect(CheckoutAttempt.updateOne).not.toHaveBeenCalled();
    expect(records.get(orderId)).toMatchObject({ state: "uncertain" });
  });

  it("treats an open session with an untrusted url as ambiguous", async () => {
    retrieveSession.mockResolvedValue(
      stripeSession({ url: "https://evil.example/c/pay/x" }),
    );
    const result = await recoverStripeCheckoutAttempt({
      orderId,
      sessionId,
      apply: true,
    });
    expect(result).toMatchObject({
      action: "manual_review",
      applied: true,
      reason: "validation_mismatch",
    });
    expect(records.get(orderId)!.gatewayUrl).toBeUndefined();
  });

  it("treats an async complete-but-unpaid session as ambiguous", async () => {
    retrieveSession.mockResolvedValue(
      stripeSession({ status: "complete", payment_status: "unpaid" }),
    );
    const result = await recoverStripeCheckoutAttempt({
      orderId,
      sessionId,
      apply: true,
    });
    expect(result).toMatchObject({
      action: "manual_review",
      applied: true,
      reason: "risk_review",
    });
    expect(settleEvent).not.toHaveBeenCalled();
  });

  it("loses gracefully when a concurrent writer wins the claim", async () => {
    raceLoses = true;
    const result = await recoverStripeCheckoutAttempt({
      orderId,
      sessionId,
      apply: true,
    });
    expect(result).toMatchObject({
      action: "no_change",
      applied: false,
      reason: "attempt_changed",
    });
    expect(settleEvent).not.toHaveBeenCalled();
    expect(records.get(orderId)).toMatchObject({ state: "uncertain" });
  });

  it("is idempotent: a second run after a restore changes nothing", async () => {
    const first = await recoverStripeCheckoutAttempt({
      orderId,
      sessionId,
      apply: true,
    });
    expect(first.applied).toBe(true);
    const settledWrites = vi.mocked(CheckoutAttempt.updateOne).mock.calls.length;

    const second = await recoverStripeCheckoutAttempt({
      orderId,
      sessionId,
      apply: true,
    });
    expect(second).toMatchObject({
      action: "no_change",
      applied: false,
      reason: "attempt_state_ready",
    });
    expect(vi.mocked(CheckoutAttempt.updateOne).mock.calls.length).toBe(
      settledWrites,
    );
    expect(retrieveSession).toHaveBeenCalledTimes(1);
    expect(settleEvent).not.toHaveBeenCalled();
  });
});
