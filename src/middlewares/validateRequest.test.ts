import { describe, expect, it } from "vitest";

import express from "express";
import type { ErrorRequestHandler, RequestHandler } from "express";
import supertest from "supertest";
import { z } from "zod";
import type { ZodType } from "zod";

import { validateRequest } from "./validateRequest.js";

const echo: RequestHandler = (req, res) => {
  res.status(200).json({
    success: true,
    validated: res.locals.validated,
    rawQuery: req.query,
  });
};

const testApp = express();
testApp.use(express.json());

testApp.post(
  "/body",
  validateRequest(
    z.object({
      body: z.object({
        name: z.string().min(1),
        quantity: z.coerce.number().int().positive(),
      }),
    }),
  ),
  echo,
);

testApp.get(
  "/items/:id",
  validateRequest(
    z.object({
      params: z.object({ id: z.string().regex(/^[0-9a-f]{24}$/) }),
    }),
  ),
  echo,
);

testApp.get(
  "/search",
  validateRequest(
    z.object({
      query: z.object({
        page: z.coerce.number().int().min(1),
        q: z.string().min(1),
      }),
    }),
  ),
  echo,
);

// An async refinement forces the asynchronous parse path.
testApp.post(
  "/async",
  validateRequest(
    z.object({
      body: z.object({
        email: z
          .string()
          .refine(async (value) => value !== "taken@example.com", {
            message: "Email is already taken",
          }),
      }),
    }),
  ),
  echo,
);

// Rejects with a plain Error so the forward path can be exercised.
const brokenSchema = {
  parseAsync: () => Promise.reject(new Error("internal detail")),
} as unknown as ZodType;
testApp.post("/broken", validateRequest(brokenSchema), echo);

// Same contract as the central error handler in src/app.ts.
const errorHandler: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  res.status(500).json({ success: false, message: "Internal server error" });
};
testApp.use(errorHandler);

describe("validateRequest", () => {
  it("accepts a valid body and stores the parsed value", async () => {
    const res = await supertest(testApp)
      .post("/body")
      .send({ name: "Mango", quantity: "42" })
      .expect(200);

    expect(res.body.validated).toEqual({
      body: { name: "Mango", quantity: 42 },
    });
  });

  it("rejects an invalid body with a 400", async () => {
    const res = await supertest(testApp)
      .post("/body")
      .send({ name: "RAW_INPUT_MARKER", quantity: "not-a-number" })
      .expect(400);

    expect(res.body.success).toBe(false);
    expect(res.body.message).toBe("Validation failed");
    expect(res.body.errors).toEqual([
      { path: "body.quantity", message: expect.any(String) },
    ]);
    expect(JSON.stringify(res.body)).not.toContain("RAW_INPUT_MARKER");
    expect(JSON.stringify(res.body)).not.toContain("not-a-number");
    expect(res.body.validated).toBeUndefined();
  });

  it("accepts valid params", async () => {
    const id = "64656d6f0000000000000001";
    const res = await supertest(testApp).get(`/items/${id}`).expect(200);

    expect(res.body.validated).toEqual({ params: { id } });
  });

  it("rejects invalid params with a 400", async () => {
    const res = await supertest(testApp).get("/items/not-an-id").expect(400);

    expect(res.body).toEqual({
      success: false,
      message: "Validation failed",
      errors: [{ path: "params.id", message: expect.any(String) }],
    });
  });

  it("accepts a valid query without touching Express 5 req.query", async () => {
    const res = await supertest(testApp)
      .get("/search?page=2&q=mango")
      .expect(200);

    expect(res.body.validated).toEqual({
      query: { page: 2, q: "mango" },
    });
    expect(res.body.rawQuery).toEqual({ page: "2", q: "mango" });
  });

  it("rejects an invalid query with a 400", async () => {
    const res = await supertest(testApp).get("/search?page=0").expect(400);

    expect(res.body).toEqual({
      success: false,
      message: "Validation failed",
      errors: [
        { path: "query.page", message: expect.any(String) },
        { path: "query.q", message: expect.any(String) },
      ],
    });
  });

  it("supports asynchronous schemas", async () => {
    await supertest(testApp)
      .post("/async")
      .send({ email: "fresh@example.com" })
      .expect(200);

    const res = await supertest(testApp)
      .post("/async")
      .send({ email: "taken@example.com" })
      .expect(400);

    expect(res.body).toEqual({
      success: false,
      message: "Validation failed",
      errors: [{ path: "body.email", message: "Email is already taken" }],
    });
  });

  it("forwards unexpected errors to the error handler", async () => {
    const res = await supertest(testApp).post("/broken").send({}).expect(500);

    expect(res.body).toEqual({
      success: false,
      message: "Internal server error",
    });
    expect(JSON.stringify(res.body)).not.toContain("internal detail");
  });
});
