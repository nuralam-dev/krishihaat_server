import type { RequestHandler } from "express";
import { ZodError } from "zod";
import type { ZodType } from "zod";

// The schema describes the request as a whole, e.g.
// z.object({ body: ..., params: ..., query: ... }); undeclared parts are
// dropped. Parsing keeps Express 5's read-only req.query untouched.
export function validateRequest(schema: ZodType): RequestHandler {
  return async (req, res, next) => {
    let validated: unknown;
    try {
      validated = await schema.parseAsync({
        body: req.body,
        params: req.params,
        query: req.query,
      });
    } catch (error) {
      if (error instanceof ZodError) {
        res.status(400).json({
          success: false,
          message: "Validation failed",
          errors: error.issues.map((issue) => ({
            path: issue.path.map(String).join("."),
            message: issue.message,
          })),
        });
        return;
      }
      // Anything else is a bug, not client input: hand it over untouched.
      next(error);
      return;
    }

    res.locals.validated = validated;
    next();
  };
}
