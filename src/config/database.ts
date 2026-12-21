import type { Db, MongoClient } from "mongodb";
import mongoose from "mongoose";
import pino from "pino";

import { env } from "./env.js";

const logger = pino();

// mongoose pins its own copy of the mongodb driver (7.9.x) while the project
// uses the top-level 7.10.x, and `Connection#setClient()` only accepts an
// instance of mongoose's own MongoClient. Creating the one shared client from
// mongoose's driver is therefore what keeps a single connection for both
// Mongoose and BetterAuth. bson value types (ObjectId, UUID) come from one
// shared package, so the adapter's id handling is unaffected.
const { MongoClient: SharedMongoClient } = mongoose.mongo;

// The driver accepts `dbName` at runtime - it is in its internal OPTIONS
// table - but the public `MongoClientOptions` type does not declare it, so
// the option object needs a narrow cast to the constructor's own type.
type SharedClientOptions = ConstructorParameters<typeof SharedMongoClient>[1];

const client = new SharedMongoClient(env.MONGODB_URI, {
  serverSelectionTimeoutMS: 10000,
  // Explicit selection also overrides any database path in the URI. Both sides
  // read back: `client.db()` below, and `connection.setClient()`, which reads
  // `client.options.dbName` and calls `client.db()` with it.
  dbName: env.MONGODB_DB_NAME,
} as SharedClientOptions);

// BetterAuth's adapter types come from the top-level `mongodb` package; the
// instance is structurally the same client, only the two type declarations differ.
export const mongoClient = client as unknown as MongoClient;
export const db: Db = client.db() as unknown as Db;

// Strip any connection string (and embedded credentials) from a message
// before it is ever logged or rethrown.
function sanitizeMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/mongodb(\+srv)?:\/\/\S+/gi, "[redacted-mongodb-uri]");
}

// Keep both pending and successful initialization across warm requests. A failed
// attempt is cleared so a later request can retry using the same client.
let connectionPromise: Promise<void> | undefined;

export function connectDatabase(): Promise<void> {
  connectionPromise ??= (async () => {
    try {
      // The client must be connected before Mongoose can adopt it.
      await client.connect();
      // Hand the already-connected client to Mongoose instead of letting it
      // create a second, independent connection.
      await mongoose.connection.setClient(client);
      logger.info("MongoDB connected");
    } catch (error) {
      connectionPromise = undefined;
      const reason = sanitizeMessage(error);
      throw new Error(`MongoDB connection failed: ${reason}`);
    }
  })();

  return connectionPromise;
}
