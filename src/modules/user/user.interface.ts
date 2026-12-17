import type { BangladeshDistrict } from "../../constants/districts.js";
import type { Role } from "../../types/auth.js";

// Projection of a BetterAuth user document that is safe to return to clients.
export interface ISafeUser {
  id: string;
  email: string;
  name: string;
  image: string | null;
  phone: string;
  district: string;
  address: string;
  farmName: string;
  role: Role;
  isVerified: boolean;
  emailVerified: boolean;
  createdAt: Date | null;
  updatedAt: Date | null;
}

// The fields a user may change about their own profile.
export interface IProfileUpdate {
  name?: string;
  image?: string;
  phone?: string;
  district?: BangladeshDistrict;
  address?: string;
  farmName?: string;
}
