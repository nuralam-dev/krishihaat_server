import { describe, expect, it } from "vitest";

import { readRecoverySettings, RecoveryError } from "./recoverStripeAttempt.js";

const orderId = "507f1f77bcf86cd799439011";
const sessionId = "cs_test_recovery0001";
const devEnv = { NODE_ENV: "development" } as NodeJS.ProcessEnv;

describe("readRecoverySettings", () => {
  it("defaults to dry-run", () => {
    expect(
      readRecoverySettings(
        ["--orderId", orderId, "--sessionId", sessionId],
        devEnv,
      ),
    ).toEqual({ orderId, sessionId, apply: false });
  });

  it("requires the explicit --apply flag for writes", () => {
    expect(
      readRecoverySettings(
        ["--orderId", orderId, "--sessionId", sessionId, "--apply"],
        devEnv,
      ),
    ).toEqual({ orderId, sessionId, apply: true });
  });

  it("refuses to run in production", () => {
    expect(() =>
      readRecoverySettings(
        ["--orderId", orderId, "--sessionId", sessionId, "--apply"],
        { NODE_ENV: "production" } as NodeJS.ProcessEnv,
      ),
    ).toThrow(RecoveryError);
    expect(() =>
      readRecoverySettings(["--orderId", orderId, "--sessionId", sessionId], {
        NODE_ENV: "production",
      } as NodeJS.ProcessEnv),
    ).toThrow(/production/);
  });

  it.each([
    [[], "Usage:"],
    [["--orderId", orderId], "Usage:"],
    [["--sessionId", sessionId], "Usage:"],
    [["--orderId", "nope", "--sessionId", sessionId], "Invalid order id"],
    [
      ["--orderId", orderId, "--sessionId", "../../etc/passwd"],
      "Invalid Stripe session id",
    ],
    [["--orderId", orderId, "--sessionId"], "--sessionId requires a value"],
    [
      ["--orderId", orderId, "--orderId", orderId, "--sessionId", sessionId],
      "provided twice",
    ],
    [
      ["--orderId", orderId, "--sessionId", sessionId, "--force"],
      "Unknown argument: --force",
    ],
  ])("rejects arguments %j", (args, message) => {
    expect(() => readRecoverySettings(args, devEnv)).toThrow(
      new RegExp(message.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    );
  });
});
