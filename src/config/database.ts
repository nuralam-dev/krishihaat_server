import { MongoClient } from "mongodb";
import type { Db } from "mongodb";
import mongoose from "mongoose";
import pino from "pino";

import { env } from "./env.js";

const logger = pino();

// mongoose pins its own copy of the mongodb driver (~7.9) while the project
// uses the top-level 7.10.x, so both sides expose a structurally identical
// but nominally distinct MongoClient type. The instances are interchangeable
// at runtime; this only reconciles the two type declarations.
type MongooseMongoClient = Parameters<typeof mongoose.connection.setClient>[0];

// Single native client shared by Mongoose and BetterAuth, so the server never
// opens a second, independent database connection.
export const mongoClient = new MongoClient(env.MONGODB_URI, {
  serverSelectionTimeoutMS: 10000,
});

// `MongoClient.db()` only resolves the database name from the connection
// string - it does not open a connection, so it is safe to build at import time.
export const db: Db = mongoClient.db();

// Strip any connection string (and embedded credentials) from a message
// before it is ever logged or rethrown.
function sanitizeMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/mongodb(\+srv)?:\/\/\S+/gi, "[redacted-mongodb-uri]");
}

export async function connectDatabase(): Promise<void> {
  try {
    // The client must be connected before Mongoose can adopt it.
    await mongoClient.connect();
    // Hand the already-connected client to Mongoose instead of letting it
    // create its own connection.
    await mongoose.connection.setClient(
      mongoClient as unknown as MongooseMongoClient,
    );
    logger.info("MongoDB connected");
  } catch (error) {
    const reason = sanitizeMessage(error);
    throw new Error(`MongoDB connection failed: ${reason}`);
  }
}
