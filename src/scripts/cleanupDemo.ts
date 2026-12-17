import "dotenv/config";

import { ObjectId, type ClientSession, type Db, type Document, type WithId } from "mongodb";

// Deliberately do not import seedDemo.ts: importing it executes the seed.
// These exact identities mirror its fixtures, not an id-prefix/email-pattern search.
const users = [
  { email: "demo.operator1@example.com", name: "Rahim Uddin", role: "operator", farmName: "Sunrise Valley Farm" },
  { email: "demo.operator2@example.com", name: "Karim Mia", role: "operator", farmName: "Riverbank Agro" },
  { email: "demo.operator3@example.com", name: "Jasim Uddin", role: "operator", farmName: "Hillview Farm" },
  { email: "demo.buyer@example.com", name: "Demo Buyer", role: "user", farmName: "" },
] as const;
const crops = ["Mango", "Guava", "Tomato", "Potato", "Spinach", "BRRI Dhan", "Wheat", "Hilsa Fish", "Natural Honey", "Cow Milk", "Turmeric", "Chili"];
// [title, crop index, operator index] in the exact seed order.
const batches = [
  ["Sunrise Mango - Grade A", 0, 0],
  ["Sunrise Tomato - Fresh Pick", 2, 0],
  ["Riverbank BRRI Dhan - Season Lot", 5, 1],
  ["Riverbank Hilsa - Ice Packed", 7, 1],
  ["Sunrise Raw Honey - Jar Lot", 8, 0],
  ["Riverbank Turmeric - Dried Fingers", 10, 1],
  ["Sunrise Potato - Sold Out Lot", 3, 0],
  ["Riverbank Guava - In Transit", 1, 1],
  ["Sunrise Wheat - Delivered Lot", 6, 0],
  ["Riverbank Milk - Delivered Lot", 9, 1],
  ["Sunrise Chili - Cancelled Lot", 11, 0],
] as const;
// [batch index, quantity kg, unit price, delivery charge] in the seed order.
const orders = [
  [0, 50, 60, 120], [1, 30, 40, 80], [3, 20, 400, 150],
  [4, 10, 900, 100], [6, 250, 25, 70], [6, 150, 25, 70],
  [7, 100, 55, 60], [8, 200, 45, 150], [9, 40, 60, 50], [10, 50, 150, 90],
] as const;
// [order index, payment status]; order 4 has no seeded payment attempt.
const payments = [
  [0, "VALID"], [1, "FAILED"], [2, "CANCELLED"], [4, "VALID"],
  [5, "VALID"], [6, "VALID"], [7, "VALID"], [8, "VALID"], [9, "VALID"],
] as const;

const collections = ["payments", "orders", "batches", "account", "session", "users"] as const;
type Collection = typeof collections[number];
type Row = WithId<Document>;
type Plan = {
  candidates: Record<Collection, Row[]>;
  totals: Record<Collection, number>;
  cropCount: number;
  seedCropCount: number;
  adminCount: number;
  blockers: string[];
};
class CleanupError extends Error {}

function fixtureId(kind: number, index: number) {
  return new ObjectId(`64656d6f000000000000${(kind * 0x100 + index + 1).toString(16).padStart(4, "0")}`);
}
function sameId(value: unknown, expected: ObjectId) {
  return value instanceof ObjectId && value.equals(expected);
}
function sameDate(value: unknown, iso: string) {
  return value instanceof Date && value.toISOString() === iso;
}
function idVariants(rows: Row[]) {
  return rows.flatMap((row) => [row._id, row._id.toHexString()]);
}
function orderIdentity(index: number) {
  const [batchIndex, quantityKg, pricePerKg, deliveryCharge] = orders[index]!;
  const [batchTitle, cropIndex, operatorIndex] = batches[batchIndex];
  return {
    batchIndex, batchTitle, cropName: crops[cropIndex], operator: users[operatorIndex],
    quantityKg, pricePerKg, deliveryCharge, totalAmount: quantityKg * pricePerKg + deliveryCharge,
  };
}

async function buildPlan(db: Db, session: ClientSession): Promise<Plan> {
  const options = { session };
  const candidates: Plan["candidates"] = {
    payments: [], orders: [], batches: [], account: [], session: [], users: [],
  };
  const totals = {} as Plan["totals"];
  const blockers: string[] = [];
  const confirm = (collection: Collection, row: Row, matches: boolean) => {
    if (matches && row._id instanceof ObjectId) candidates[collection].push(row);
    else blockers.push(`${collection}/${String(row._id)}: fixture identity mismatch; protected.`);
  };

  for (const fixture of users) {
    const matches = await db.collection("users").find({ email: fixture.email }, options).toArray();
    if (matches.length > 1) blockers.push(`users: duplicate reserved identity ${fixture.email}; protected.`);
    for (const row of matches) {
      confirm("users", row, matches.length === 1 && row.role === fixture.role
        && row.name === fixture.name && (row.farmName ?? "") === fixture.farmName);
    }
  }

  for (const [index, [title, cropIndex, operatorIndex]] of batches.entries()) {
    const row = await db.collection("batches").findOne({ _id: fixtureId(2, index) }, options);
    if (!row) continue;
    const operator = users[operatorIndex];
    confirm("batches", row, row.title === title && row.cropName === crops[cropIndex]
      && row.operatorEmail === operator.email && row.operatorName === operator.name
      && row.farmName === operator.farmName && sameDate(row.createdAt, "2026-11-20T00:00:00.000Z"));
  }
  for (const [index] of orders.entries()) {
    const row = await db.collection("orders").findOne({ _id: fixtureId(3, index) }, options);
    if (!row) continue;
    const fixture = orderIdentity(index);
    confirm("orders", row, sameId(row.batchId, fixtureId(2, fixture.batchIndex))
      && row.batchTitle === fixture.batchTitle && row.cropName === fixture.cropName
      && row.operatorEmail === fixture.operator.email && row.farmName === fixture.operator.farmName
      && row.buyerEmail === users[3].email && row.buyerName === users[3].name
      && row.buyerPhone === "01712345678" && row.deliveryAddress === "House 12, Road 5, Dhanmondi"
      && row.deliveryDistrict === "Dhanmondi" && row.quantityKg === fixture.quantityKg
      && row.pricePerKg === fixture.pricePerKg && row.deliveryCharge === fixture.deliveryCharge
      && row.totalAmount === fixture.totalAmount && sameDate(row.createdAt, "2026-12-10T00:00:00.000Z"));
  }
  for (const [index, [orderIndex, status]] of payments.entries()) {
    const number = String(index + 1).padStart(4, "0");
    // Seed insertion also reserves tranId: a collision under another id must block cleanup.
    const rows = await db.collection("payments").find({ $or: [
      { _id: fixtureId(4, index) }, { tranId: `DEMO-TRX-${number}` },
    ] }, options).toArray();
    const fixture = orderIdentity(orderIndex);
    for (const row of rows) {
      confirm("payments", row, sameId(row._id, fixtureId(4, index))
        && sameId(row.orderId, fixtureId(3, orderIndex)) && sameId(row.batchId, fixtureId(2, fixture.batchIndex))
        && row.tranId === `DEMO-TRX-${number}` && row.valId === (status === "VALID" ? `DEMO-VAL-${number}` : "")
        && row.status === status && row.amount === fixture.totalAmount && row.currency === "BDT"
        && row.buyerEmail === users[3].email && row.operatorEmail === fixture.operator.email
        && row.cropName === fixture.cropName && sameDate(row.createdAt, "2026-12-10T00:00:00.000Z"));
    }
  }

  const userIds = idVariants(candidates.users);
  for (const collection of ["account", "session"] as const) {
    const rows = await db.collection(collection).find({ userId: { $in: userIds } }, options).toArray();
    for (const row of rows) {
      const owner = candidates.users.find((user) => String(user._id) === String(row.userId));
      // Only the credential account created by seed sign-up is a demo account.
      const matches = Boolean(owner) && (collection === "session" || row.providerId === "credential"
        && String(row.accountId) === String(owner!._id));
      confirm(collection, row, matches);
    }
  }

  // All known incoming references from the inspected models. Check outside the
  // exact confirmed set, including records belonging to a reserved demo email
  // but created through the real application instead of the seed.
  const emails = candidates.users.map((row) => row.email as string);
  const batchIds = idVariants(candidates.batches);
  const orderIds = idVariants(candidates.orders);
  const incoming: Record<Collection, Document> = {
    batches: { $or: [{ operatorEmail: { $in: emails } }, { userId: { $in: userIds } }] },
    orders: { $or: [{ batchId: { $in: batchIds } }, { buyerEmail: { $in: emails } }, { operatorEmail: { $in: emails } }, { userId: { $in: userIds } }] },
    payments: { $or: [{ orderId: { $in: orderIds } }, { batchId: { $in: batchIds } }, { buyerEmail: { $in: emails } }, { operatorEmail: { $in: emails } }, { userId: { $in: userIds } }] },
    account: { userId: { $in: userIds } },
    session: { userId: { $in: userIds } },
    users: { _id: { $in: [] } },
  };
  for (const collection of collections) {
    const foreign = await db.collection(collection).find({
      $and: [incoming[collection], { _id: { $nin: candidates[collection].map((row) => row._id) } }],
    }, { ...options, projection: { _id: 1 }, collation: { locale: "en", strength: 2 } }).toArray();
    for (const row of foreign) blockers.push(`${collection}/${String(row._id)}: non-demo record references a deletion candidate; protected.`);
    totals[collection] = await db.collection(collection).countDocuments({}, options);
  }
  // Verification tokens are not deletion candidates. Refuse rather than orphan
  // a token that uses a targeted user's exact email/id as its identifier.
  const verificationRefs = await db.collection("verification").find({
    $or: [{ userId: { $in: userIds } }, { identifier: { $in: [...emails, ...userIds] } }],
  }, { ...options, projection: { _id: 1 }, collation: { locale: "en", strength: 2 } }).toArray();
  for (const row of verificationRefs) blockers.push(`verification/${String(row._id)}: protected record references a deletion candidate.`);

  return {
    candidates, totals, blockers,
    cropCount: await db.collection("crops").countDocuments({}, options),
    seedCropCount: await db.collection("crops").countDocuments({ name: { $in: crops } }, { ...options, collation: { locale: "en", strength: 2 } }),
    adminCount: await db.collection("users").countDocuments({ role: "admin" }, options),
  };
}

function report(plan: Plan, apply: boolean) {
  console.log(apply ? "APPLY: transaction committed." : "DRY RUN: no records deleted. Use --apply for transactional cleanup.");
  for (const collection of collections) {
    const rows = plan.candidates[collection];
    console.log(`${collection}: total=${plan.totals[collection]}, candidates=${rows.length}, protected=${plan.totals[collection] - rows.length}`);
    // Do not print documents: account/session rows contain password/token material.
    for (const row of rows) console.log(`  ${String(row._id)}`);
  }
  console.log(`crops: protected=${plan.cropCount} (seed crop names present=${plan.seedCropCount}/12); deletion candidates=0`);
  console.log(`admins: protected=${plan.adminCount}; other non-demo users protected=${plan.totals.users - plan.candidates.users.length - plan.adminCount}`);
  for (const blocker of plan.blockers) console.log(`BLOCKER: ${blocker}`);
}

async function run() {
  if (process.env.NODE_ENV?.trim().toLowerCase() === "production") throw new CleanupError("cleanup:demo is blocked in production.");
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--apply") || args.length > 1) throw new CleanupError("Usage: npm run cleanup:demo [-- --apply]");
  const apply = args.includes("--apply");
  // Dynamic import keeps production/argument rejection ahead of any DB connection.
  const { connectDatabase, db, mongoClient } = await import("../config/database.js");
  try {
    await connectDatabase();
    const session = mongoClient.startSession();
    try {
      let plan: Plan | undefined;
      await session.withTransaction(async () => {
        plan = await buildPlan(db, session);
        if (plan.blockers.length > 0) {
          report(plan, false);
          throw new CleanupError("Cleanup blocked. No deletion was committed; resolve the protected references/identity conflicts first.");
        }
        if (!apply) return;
        // Child records first; every filter is a finite set of confirmed ids.
        for (const collection of collections) {
          const ids = plan.candidates[collection].map((row) => row._id);
          if (ids.length === 0) continue;
          const result = await db.collection(collection).deleteMany({ _id: { $in: ids } }, { session });
          if (result.deletedCount !== ids.length) throw new CleanupError("Candidate set changed; cleanup transaction aborted.");
        }
      }, { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" }, readPreference: "primary" });
      if (plan) report(plan, apply);
    } finally {
      await session.endSession();
    }
  } finally {
    await mongoClient.close();
  }
}

void run().catch((error: unknown) => {
  // Driver errors can contain connection strings or documents. Never log them.
  console.error(error instanceof CleanupError ? error.message : "cleanup:demo could not complete. Check database connectivity/transaction support and rerun the dry-run.");
  process.exitCode = 1;
});
