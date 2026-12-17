import "dotenv/config";

import { readFile } from "node:fs/promises";
import { ObjectId } from "mongodb";
import type { Db, Document, Filter, WithId } from "mongodb";

// Keep these positions in sync with cropInputs and batchInputs in seedDemo.ts.
// Importing that executable would reseed the database, so it is never imported.
const demoCrops = [
  { name: "Mango", batches: [0] },
  { name: "Guava", batches: [7] },
  { name: "Tomato", batches: [1] },
  { name: "Potato", batches: [6] },
  { name: "Spinach", batches: [] },
  { name: "BRRI Dhan", batches: [2] },
  { name: "Wheat", batches: [8] },
  { name: "Hilsa Fish", batches: [3] },
  { name: "Natural Honey", batches: [4] },
  { name: "Cow Milk", batches: [9] },
  { name: "Turmeric", batches: [5] },
  { name: "Chili", batches: [10] },
] as const;

const usage = "Usage: npm run seed:images -- <mapping.json> [--apply]\n" +
  "Defaults to a read-only dry-run. Fill demo-images.example.json with direct HTTPS ImgBB image URLs.\n" +
  "Blank or omitted entries are reported as missing mappings and skipped.";

function fixtureId(kind: 1 | 2, index: number): ObjectId {
  const suffix = (kind * 0x100 + index + 1).toString(16).padStart(4, "0");
  return new ObjectId(`64656d6f000000000000${suffix}`);
}

function readArguments(): { file: string; apply: boolean } | null {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "--help") {
    console.log(usage);
    return null;
  }
  let file: string | undefined;
  let apply = false;
  for (const arg of args) {
    if (arg === "--apply" && !apply) apply = true;
    else if (!arg.startsWith("-") && !file) file = arg;
    else throw new Error(usage);
  }
  if (!file) throw new Error(usage);
  return { file, apply };
}

function validateImageUrl(value: string, cropName: string): string {
  try {
    const url = new URL(value);
    const path = decodeURIComponent(url.pathname).split("/");
    if (
      url.protocol !== "https:" || url.hostname !== "i.ibb.co" ||
      url.username || url.password || url.port || url.search || url.hash ||
      path.length !== 3 || !/^[a-z0-9]+$/i.test(path[1]) ||
      /[\\\u0000-\u001f\u007f]/.test(path[2]) ||
      !/^.+\.(?:jpe?g|png|webp|gif|avif)$/i.test(path[2])
    ) throw new Error("Invalid image URL");
    return url.href;
  } catch {
    throw new Error(`${cropName}: supply a direct HTTPS image URL on i.ibb.co, without credentials, a port, query or fragment.`);
  }
}

async function readMapping(file: string): Promise<Map<string, string>> {
  const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("The mapping must be a JSON object keyed by exact seeded crop names.");
  }
  const names = new Set<string>(demoCrops.map((crop) => crop.name));
  const mapping = new Map<string, string>();
  for (const [name, value] of Object.entries(parsed)) {
    if (!names.has(name)) throw new Error(`Unknown seeded crop name: ${name}`);
    if (typeof value !== "string") throw new Error(`${name}: image URL must be a string (blank to skip).`);
    if (value.trim()) mapping.set(name, validateImageUrl(value.trim(), name));
  }
  return mapping;
}

function isPlaceholder(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) &&
      url.hostname === "placehold.co" && !url.username && !url.password && !url.port;
  } catch {
    return false;
  }
}

type Counts = { matched: number; wouldUpdate: number; updated: number; preserved: number; missing: number; changedDuringRun: number };
function newCounts(): Counts {
  return { matched: 0, wouldUpdate: 0, updated: 0, preserved: 0, missing: 0, changedDuringRun: 0 };
}

async function replaceImage(
  db: Db,
  collection: "crops" | "batches",
  identity: Filter<Document>,
  record: WithId<Document> | null,
  image: string,
  cropName: string,
  counts: Counts,
  apply: boolean,
  checkStopped: () => void,
): Promise<void> {
  if (!record) {
    counts.missing += 1;
    console.log(`Missing/mismatched ${collection}: ${cropName} (${String(identity._id)}).`);
    return;
  }
  counts.matched += 1;
  if (!isPlaceholder(record.image)) {
    counts.preserved += 1;
    return;
  }
  counts.wouldUpdate += 1;
  if (!apply) {
    console.log(`Would replace ${collection} image: ${cropName} (${String(record._id)}).`);
    return;
  }
  checkStopped();
  // Compare-and-set preserves an image or relation changed since the read.
  // Native driver: no model hooks, timestamps, upserts or index creation.
  const result = await db.collection(collection).updateOne(
    { ...identity, image: record.image },
    { $set: { image } },
  );
  counts.updated += result.modifiedCount;
  if (result.matchedCount === 0) counts.changedDuringRun += 1;
}

async function updateImages(mapping: Map<string, string>, apply: boolean): Promise<void> {
  // Validation finishes before importing database configuration or connecting.
  const { db, mongoClient } = await import("../config/database.js");
  const counts = { crops: newCounts(), batches: newCounts() };
  let stopped = false;
  const stop = (code: number) => { stopped = true; process.exitCode = code; };
  const onInterrupt = () => stop(130);
  const onTerminate = () => stop(143);
  const checkStopped = () => { if (stopped) throw new Error("Interrupted; no further updates will be attempted."); };
  process.on("SIGINT", onInterrupt);
  process.on("SIGTERM", onTerminate);

  try {
    // Avoid adopting the connection into Mongoose or starting model index work.
    await mongoClient.connect();
    for (const [index, crop] of demoCrops.entries()) {
      checkStopped();
      const image = mapping.get(crop.name);
      if (!image) continue;
      const cropIdentity = { _id: fixtureId(1, index), name: crop.name };
      const record = await db.collection("crops").findOne(cropIdentity, { projection: { _id: 1, image: 1 } });
      await replaceImage(db, "crops", cropIdentity, record, image, crop.name, counts.crops, apply, checkStopped);

      for (const batchIndex of crop.batches) {
        checkStopped();
        const batchIdentity: Filter<Document> = { _id: fixtureId(2, batchIndex), cropName: crop.name };
        const batch = await db.collection("batches").findOne(batchIdentity, { projection: { _id: 1, image: 1, cropId: 1 } });
        // seedDemo may reuse a crop that existed under another ID. Follow that
        // actual relation for the batch, but never edit the non-demo crop itself.
        const relatedCrop = batch?.cropId instanceof ObjectId
          ? await db.collection("crops").findOne({ _id: batch.cropId, name: crop.name }, { projection: { _id: 1 } })
          : null;
        if (batch && relatedCrop) batchIdentity.cropId = relatedCrop._id;
        await replaceImage(db, "batches", batchIdentity, relatedCrop ? batch : null, image, crop.name, counts.batches, apply, checkStopped);
      }
    }
  } finally {
    console.log(`${apply ? "Apply" : "Dry-run"} counts (only records with supplied mappings):`);
    console.table(counts);
    try {
      // Also runs if connection establishment or an update fails.
      await mongoClient.close();
    } finally {
      process.off("SIGINT", onInterrupt);
      process.off("SIGTERM", onTerminate);
    }
  }
}

async function run(): Promise<void> {
  try {
    const settings = readArguments();
    if (!settings) return;
    const mapping = await readMapping(settings.file);
    const missing = demoCrops.filter((crop) => !mapping.has(crop.name)).map((crop) => crop.name);
    console.log(`Mappings: matched=${mapping.size}, missing=${missing.length}. Mode: ${settings.apply ? "APPLY" : "DRY-RUN (no writes)"}.`);
    if (missing.length) console.log(`Missing image mappings: ${missing.join(", ")}.`);
    if (mapping.size === 0) {
      console.log("Records: matched=0, updated=0; no URLs supplied, so no database connection was opened.");
      return;
    }
    await updateImages(mapping, settings.apply);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`seed:images failed: ${message.replace(/mongodb(\+srv)?:\/\/\S+/gi, "[redacted-mongodb-uri]")}`);
    process.exitCode ||= 1;
  }
}

void run();
