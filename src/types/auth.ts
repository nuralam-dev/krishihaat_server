// Shared authentication types for the Express request pipeline.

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
  }
}
