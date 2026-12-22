// Shared authentication types for the Express request pipeline.
import type { Document, WithId } from "mongodb";

export type Role = "user" | "operator" | "admin";

export interface AuthUser {
  id: string;
  email: string;
  role: Role;
  isVerified: boolean;
}

declare module "express-serve-static-core" {
  interface Request {
    user?: AuthUser;
    /** User document already loaded by requireAuth; lets handlers skip a duplicate read. */
    authRecord?: WithId<Document>;
  }
}
