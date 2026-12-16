import mongoose from "mongoose";
import pino from "pino";

import { env } from "./env.js";

const logger = pino();

// Strip any connection string (and embedded credentials) from a message
// before it is ever logged or rethrown.
function sanitizeMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/mongodb(\+srv)?:\/\/\S+/gi, "[redacted-mongodb-uri]");
}

export async function connectDatabase(): Promise<void> {
  try {
    await mongoose.connect(env.MONGODB_URI, {
      serverSelectionTimeoutMS: 10000,
    });
    logger.info("MongoDB connected");
  } catch (error) {
    const reason = sanitizeMessage(error);
    throw new Error(`MongoDB connection failed: ${reason}`);
  }
}
