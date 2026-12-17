import { ObjectId } from "mongodb";
import type { Document, WithId } from "mongodb";

import { db } from "../../config/database.js";
import type { IProfileUpdate, ISafeUser } from "./user.interface.js";

type UserDoc = WithId<Document>;

function httpError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}

function toObjectId(id: string): ObjectId {
  if (!/^[0-9a-f]{24}$/i.test(id)) throw httpError(400, "Invalid user id");
  return new ObjectId(id);
}

async function findUser(id: string): Promise<UserDoc | null> {
  return db.collection("users").findOne({ _id: toObjectId(id) });
}

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

// Never returns account, session or token material.
function toSafeUser(doc: UserDoc): ISafeUser {
  return {
    id: String(doc._id),
    email: text(doc.email),
    name: text(doc.name),
    image: typeof doc.image === "string" ? doc.image : null,
    phone: text(doc.phone),
    district: text(doc.district),
    address: text(doc.address),
    farmName: text(doc.farmName),
    role: doc.role === "admin" || doc.role === "operator" ? doc.role : "user",
    isVerified: doc.isVerified === true,
    emailVerified: doc.emailVerified === true,
    createdAt: doc.createdAt instanceof Date ? doc.createdAt : null,
    updatedAt: doc.updatedAt instanceof Date ? doc.updatedAt : null,
  };
}

export async function getProfile(userId: string): Promise<ISafeUser> {
  const doc = await findUser(userId);
  if (!doc) throw httpError(404, "User not found");
  return toSafeUser(doc);
}

export async function updateProfile(
  userId: string,
  patch: IProfileUpdate,
): Promise<ISafeUser> {
  const doc = await findUser(userId);
  if (!doc) throw httpError(404, "User not found");

  if (patch.farmName !== undefined && doc.role !== "operator") {
    throw httpError(400, "Farm name can only be edited by operators");
  }

  const updated = await db
    .collection("users")
    .findOneAndUpdate(
      { _id: doc._id },
      { $set: { ...patch, updatedAt: new Date() } },
      { returnDocument: "after" },
    );
  if (!updated) throw httpError(404, "User not found");
  return toSafeUser(updated);
}

export async function listUsers(): Promise<ISafeUser[]> {
  const docs = await db
    .collection("users")
    .find()
    .sort({ createdAt: -1 })
    .toArray();
  return docs.map(toSafeUser);
}

export async function setVerification(
  userId: string,
  isVerified: boolean,
): Promise<ISafeUser> {
  const doc = await findUser(userId);
  if (!doc) throw httpError(404, "User not found");

  if (doc.role !== "operator") {
    throw httpError(400, "Only operators can be verified or unverified");
  }

  const updated = await db
    .collection("users")
    .findOneAndUpdate(
      { _id: doc._id },
      { $set: { isVerified, updatedAt: new Date() } },
      { returnDocument: "after" },
    );
  if (!updated) throw httpError(404, "User not found");
  return toSafeUser(updated);
}
