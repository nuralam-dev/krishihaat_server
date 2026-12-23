import cors from "cors";
import express from "express";
import type { ErrorRequestHandler, RequestHandler } from "express";
import helmet from "helmet";
import { pinoHttp } from "pino-http";
import { toNodeHandler } from "better-auth/node";

import { connectDatabase } from "./config/database.js";
import { auth, clientOrigin, clientOrigins } from "./lib/auth.js";
import { authFeatureLog, logFeatureStatus } from "./lib/feature-logs.js";
import adminRouter from "./modules/admin/admin.route.js";
import aiRouter from "./modules/ai/ai.route.js";
import batchRouter from "./modules/batch/batch.route.js";
import cropRouter from "./modules/crop/crop.route.js";
import dashboardRouter from "./modules/dashboard/dashboard.route.js";
import orderRouter from "./modules/order/order.route.js";
import paymentRouter from "./modules/payment/payment.route.js";
import { stripeWebhook } from "./modules/payment/stripe-webhook.controller.js";
import { isPaymentCallbackUrl } from "./modules/payment/payment-callback.http.js";
import uploadRouter from "./modules/upload/upload.route.js";
import userRouter, { adminUserRouter } from "./modules/user/user.route.js";

// Vercel imports this module without running `server.ts`, so the optional
// integration warnings have to live here to fire in production too.
logFeatureStatus();

const app = express();

app.disable("x-powered-by");

// Routing matches on `req.url`, and a duplicated leading slash
// (`//api/auth/callback/google`) never matches `/api/auth/*splat`, so an
// otherwise valid auth request would fall through to the 404 below. Collapse
// it before any router runs; `req.originalUrl` keeps the untouched path for
// logging.
app.use((req, _res, next) => {
  if (req.url.startsWith("//")) {
    req.url = req.url.replace(/^\/+/, "/");
  }
  next();
});

// Vercel's TS resolver selects Helmet's CJS declarations for this ESM import.
// Accept both export shapes while retaining a statically traceable import.
function securityHeaders(
  factory: (() => RequestHandler) | { default: () => RequestHandler },
): RequestHandler {
  return typeof factory === "function" ? factory() : factory.default();
}
app.use(securityHeaders(helmet));
// The client app runs on its own origin, and Google sign-in posts to
// /api/auth from that origin, so every client origin has to be allowed.
app.use(
  cors({
    origin: clientOrigins,
    credentials: true,
  }),
);
// Vercel imports this app without running server.ts. Initialize the shared
// database before any API handler, without consuming the request body.
app.use("/api", async (_req, _res, next) => {
  await connectDatabase();
  next();
});

// Stripe verifies the exact signed bytes, before any JSON parser or buyer auth.
app.post(
  "/api/payments/stripe/webhook",
  express.raw({ type: "application/json" }),
  stripeWebhook,
);

app.use(
  pinoHttp({
    autoLogging: { ignore: (req) => isPaymentCallbackUrl(req.url) },
  }),
);

// BetterAuth reads the raw request body itself, so it has to run before
// express.json() consumes the stream. Express 5 needs the named wildcard.
// `authFeatureLog` only attaches a `finish` listener, so it must run first.
// This pair must stay above the catch-all 404 at the bottom of this file:
// `/api/auth/*splat` is what matches every BetterAuth endpoint, including the
// Google callback at `/api/auth/callback/google`.
app.use("/api/auth", authFeatureLog);
app.all("/api/auth/*splat", toNodeHandler(auth));

const json = express.json();
app.use((req, res, next) => {
  // Gateway callbacks have their own bounded form parser and sanitized errors.
  if (isPaymentCallbackUrl(req.url)) {
    next();
    return;
  }
  json(req, res, next);
});

app.get("/health", (_req, res) => {
  res.status(200).json({
    success: true,
    message: "KrishiHaat API is running",
  });
});

// BetterAuth's production default for a failed OAuth round trip is a redirect
// to this server's own `/?error=<code>`. Without a route here that rendered
// the JSON 404 below, so a sign-in failure looked like a broken route.
// Forward the code to the client's login page; the bare API root gets a real
// answer instead of a 404.
app.get("/", (req, res) => {
  const error = req.query.error;
  if (typeof error === "string" && error.length > 0) {
    res.redirect(
      302,
      `${clientOrigin}/login?error=${encodeURIComponent(error)}`,
    );
    return;
  }

  res.status(200).json({
    success: true,
    message: "KrishiHaat API",
    health: "/health",
  });
});

app.use("/api/crops", cropRouter);
app.use("/api/users", userRouter);
app.use("/api/admin/users", adminUserRouter);
// Mounted after /api/admin/users so user management keeps its exact paths;
// this router serves /api/admin/{stats,batches,payments} and falls through
// for anything else.
app.use("/api/admin", adminRouter);
app.use("/api/batches", batchRouter);
app.use("/api/orders", orderRouter);
app.use("/api/payments", paymentRouter);
app.use("/api/dashboard", dashboardRouter);
app.use("/api/uploads", uploadRouter);
app.use("/api/ai", aiRouter);

// 404 for unknown routes
app.use((_req, res) => {
  res.status(404).json({
    success: false,
    message: "Route not found",
  });
});

// Central error handling
const errorHandler: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }

  const rawStatus =
    typeof err === "object" && err !== null
      ? ((err as { status?: unknown; statusCode?: unknown }).status ??
        (err as { statusCode?: unknown }).statusCode)
      : undefined;

  const status =
    typeof rawStatus === "number" &&
    Number.isInteger(rawStatus) &&
    rawStatus >= 400 &&
    rawStatus <= 599
      ? rawStatus
      : 500;

  const message =
    status >= 500 || !(err instanceof Error)
      ? "Internal server error"
      : err.message;

  res.status(status).json({
    success: false,
    message,
  });
};

app.use(errorHandler);

export default app;
