import "dotenv/config";

import type { StripeRecoveryResult } from "../modules/payment/stripe-checkout.service.js";

const ORDER_ID_PATTERN = /^[0-9a-f]{24}$/i;
const STRIPE_SESSION_PATTERN = /^cs_[a-zA-Z0-9_]+$/;

export class RecoveryError extends Error {}

export interface RecoverySettings {
  orderId: string;
  sessionId: string;
  apply: boolean;
}

/**
 * Explicit flags only: nothing is inferred, nothing is written without
 * --apply, and production environments are refused outright.
 */
export function readRecoverySettings(
  args: string[],
  environment: NodeJS.ProcessEnv,
): RecoverySettings {
  if (environment.NODE_ENV === "production")
    throw new RecoveryError(
      "Stripe recovery is refused in production; use the reviewed support process instead.",
    );

  let orderId = "";
  let sessionId = "";
  let apply = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--apply") {
      apply = true;
    } else if (arg === "--orderId" || arg === "--sessionId") {
      const value = args[index + 1];
      if (!value || value.startsWith("--"))
        throw new RecoveryError(`${arg} requires a value.`);
      index += 1;
      if (arg === "--orderId") {
        if (orderId) throw new RecoveryError("--orderId was provided twice.");
        orderId = value;
      } else {
        if (sessionId) throw new RecoveryError("--sessionId was provided twice.");
        sessionId = value;
      }
    } else {
      throw new RecoveryError(`Unknown argument: ${arg}`);
    }
  }
  if (!orderId || !sessionId)
    throw new RecoveryError(
      "Usage: npm run recover:stripe -- --orderId <24-hex> --sessionId <cs_...> [--apply]",
    );
  if (!ORDER_ID_PATTERN.test(orderId))
    throw new RecoveryError("Invalid order id.");
  if (!STRIPE_SESSION_PATTERN.test(sessionId))
    throw new RecoveryError("Invalid Stripe session id.");
  return { orderId, sessionId, apply };
}

/** Credentials must never reach the terminal or a log drain. */
function safeMessage(error: unknown): string {
  if (error instanceof RecoveryError) return error.message;
  const message = error instanceof Error ? error.message : String(error);
  return message
    .replace(/sk_test_[A-Za-z0-9]+/g, "sk_test_<redacted>")
    .replace(/whsec_[A-Za-z0-9]+/g, "whsec_<redacted>")
    .replace(/Bearer\s+\S+/gi, "Bearer <redacted>")
    .replace(/mongodb(\+srv)?:\/\/\S+/gi, "mongodb://<redacted>");
}

export async function runStripeRecovery(
  args = process.argv.slice(2),
  environment = process.env,
): Promise<void> {
  let settings: RecoverySettings;
  try {
    settings = readRecoverySettings(args, environment);
  } catch (error) {
    console.error(safeMessage(error));
    process.exitCode = 1;
    return;
  }

  const { connectDatabase, mongoClient } = await import(
    "../config/database.js"
  );
  try {
    await connectDatabase();
    const { recoverStripeCheckoutAttempt } = await import(
      "../modules/payment/stripe-checkout.service.js"
    );
    const result: StripeRecoveryResult = await recoverStripeCheckoutAttempt(
      settings,
    );
    console.log(
      JSON.stringify({
        mode: settings.apply ? "apply" : "dry-run",
        orderId: result.orderId,
        sessionId: result.sessionId,
        action: result.action,
        applied: result.applied,
        reason: result.reason,
        attemptState: result.attemptState,
      }),
    );
  } catch (error) {
    console.error(`Stripe recovery failed: ${safeMessage(error)}`);
    process.exitCode = 1;
  } finally {
    try {
      await mongoClient.close();
    } catch {
      // Process exits regardless.
    }
  }
}

import { pathToFileURL } from "node:url";

// Auto-run only when executed as a script; tests import the guards safely.
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  void runStripeRecovery();
}
