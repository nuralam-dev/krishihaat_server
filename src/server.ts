import "dotenv/config";

import pino from "pino";

import app from "./app.js";

const logger = pino();
const port = Number(process.env.PORT) || 5000;

const server = app.listen(port);

server.once("listening", () => {
  logger.info({ port }, "KrishiHaat API started");
});

server.once("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EADDRINUSE") {
    logger.error(
      { port, err: error.message },
      "Port is already in use. Set PORT to a different value.",
    );
  } else {
    logger.error({ port, err: error.message }, "Failed to start KrishiHaat API");
  }
  process.exit(1);
});
