import cors from "cors";
import express from "express";
import helmet from "helmet";
import { pinoHttp } from "pino-http";

const app = express();

app.disable("x-powered-by");

app.use(helmet());
app.use(
  cors({
    origin: process.env.CLIENT_URL ?? "http://localhost:3000",
  }),
);
app.use(pinoHttp());

app.get("/health", (_req, res) => {
  res.status(200).json({
    success: true,
    message: "KrishiHaat API is running",
  });
});

export default app;
