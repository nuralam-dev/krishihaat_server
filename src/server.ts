import "dotenv/config";

import pino from "pino";

import { env } from "./config/env.js";
import app from "./app.js";
import { connectDatabase } from "./config/database.js";

const logger = pino();

// Validate environment, then connect to MongoDB before starting Express.
try {
  await connectDatabase();
} catch (error) {
  logger.error(
    { reason: error instanceof Error ? error.message : String(error) },
    "Database connection failed - server not started",
  );
  process.exit(1);
}

const server = app.listen(env.PORT);

server.once("listening", () => {
  logger.info({ port: env.PORT }, "KrishiHaat API started");
});

server.once("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EADDRINUSE") {
    logger.error(
      { port: env.PORT, err: error.message },
      "Port is already in use. Set PORT to a different value.",
    );
  } else {
    logger.error(
      { port: env.PORT, err: error.message },
      "Failed to start KrishiHaat API",
    );
  }
  process.exit(1);
});
