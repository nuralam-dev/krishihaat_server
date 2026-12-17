import "dotenv/config";

import type { CollationOptions, Db, Document } from "mongodb";

import type { BatchStatus, IBatch } from "../modules/batch/batch.interface.js";
import type { CropCategory, ICrop } from "../modules/crop/crop.interface.js";
import type {
  IOrder,
  OrderStatus,
  PaymentStatus,
} from "../modules/order/order.interface.js";
import type {
  IPayment,
  PaymentAttemptStatus,
} from "../modules/payment/payment.interface.js";

// "demo" in hex plus zero padding: every fixture id is 64656d6f000000000000xxxx.
const FIXTURE_PREFIX = "64656d6f000000000000";

// kind 1 = crop, 2 = batch, 3 = order, 4 = payment, then the row position.
function fixtureHex(kind: number, index: number): string {
  const suffix = (kind * 0x100 + index + 1).toString(16).padStart(4, "0");
  return `${FIXTURE_PREFIX}${suffix}`;
}

function demoImage(label: string): string {
  return `https://placehold.co/600x400?text=${encodeURIComponent(label)}`;
}

const CROP_CREATED_AT = new Date("2026-06-01T00:00:00.000Z");
const BATCH_CREATED_AT = new Date("2026-11-20T00:00:00.000Z");
const ORDER_CREATED_AT = new Date("2026-12-10T00:00:00.000Z");

const BUYER_NAME = "Demo Buyer";
const BUYER_EMAIL = "demo.buyer@example.com";
const BUYER_PHONE = "01712345678";
const DELIVERY_ADDRESS = "House 12, Road 5, Dhanmondi";
const DELIVERY_DISTRICT = "Dhanmondi";

// Reserved addresses: the seed never reads or writes any other account.
type DemoUser = {
  name: string;
  email: string;
  // Present only for operators, which BetterAuth requires at sign-up.
  farmName?: string;
  verified: boolean;
};

const demoUsers: DemoUser[] = [
  {
    name: "Rahim Uddin",
    email: "demo.operator1@example.com",
    farmName: "Sunrise Valley Farm",
    verified: true,
  },
  {
    name: "Karim Mia",
    email: "demo.operator2@example.com",
    farmName: "Riverbank Agro",
    verified: true,
  },
  {
    name: "Jasim Uddin",
    email: "demo.operator3@example.com",
    farmName: "Hillview Farm",
    verified: false,
  },
  { name: BUYER_NAME, email: BUYER_EMAIL, verified: false },
];

type CropInput = {
  name: string;
  category: CropCategory;
  season: string;
  description: string;
};

// Twelve crops so all six categories are represented.
const cropInputs: CropInput[] = [
  {
    name: "Mango",
    category: "Fruit",
    season: "Summer",
    description: "Sweet, tree-ripened mangoes from Rajshahi orchards.",
  },
  {
    name: "Guava",
    category: "Fruit",
    season: "Winter",
    description: "Crisp guavas grown without artificial ripening.",
  },
  {
    name: "Tomato",
    category: "Vegetable",
    season: "Winter",
    description: "Firm salad tomatoes from the cool season.",
  },
  {
    name: "Potato",
    category: "Vegetable",
    season: "Winter",
    description: "Clean, medium-sized potatoes from northern fields.",
  },
  {
    name: "Spinach",
    category: "Vegetable",
    season: "Year-round",
    description: "Tender leafy spinach cut fresh every morning.",
  },
  {
    name: "BRRI Dhan",
    category: "Rice & Grain",
    season: "Monsoon",
    description: "High-yield BRRI paddy, sun-dried and polished.",
  },
  {
    name: "Wheat",
    category: "Rice & Grain",
    season: "Winter",
    description: "Winter wheat grains, cleaned and ready to mill.",
  },
  {
    name: "Hilsa Fish",
    category: "Fish",
    season: "Monsoon",
    description: "Freshwater hilsa, ice-packed on the day of catch.",
  },
  {
    name: "Natural Honey",
    category: "Honey & Dairy",
    season: "Year-round",
    description: "Raw, unheated honey collected from hill apiaries.",
  },
  {
    name: "Cow Milk",
    category: "Honey & Dairy",
    season: "Year-round",
    description: "Whole milk from a single dairy herd.",
  },
  {
    name: "Turmeric",
    category: "Spice",
    season: "Winter",
    description: "Sun-dried turmeric fingers with deep colour.",
  },
  {
    name: "Chili",
    category: "Spice",
    season: "Summer",
    description: "Hot green chilies, picked while still glossy.",
  },
];

type BatchInput = {
  crop: number;
  operator: number;
  title: string;
  description: string;
  district: string;
  harvestInDays: number;
  totalKg: number;
  minOrderKg: number;
  pricePerKg: number;
  deliveryCharge: number;
  status: BatchStatus;
};

// Six buyable batches with a future harvest, plus a sold-out, a dispatched,
// two delivered and a cancelled example.
const batchInputs: BatchInput[] = [
  {
    crop: 0,
    operator: 0,
    title: "Sunrise Mango - Grade A",
    description: "Tree-ripened mangoes, sorted and packed in crates.",
    district: "Rajshahi",
    harvestInDays: 18,
    totalKg: 500,
    minOrderKg: 10,
    pricePerKg: 60,
    deliveryCharge: 120,
    status: "open",
  },
  {
    crop: 2,
    operator: 0,
    title: "Sunrise Tomato - Fresh Pick",
    description: "Firm tomatoes packed in ventilated boxes.",
    district: "Rajshahi",
    harvestInDays: 10,
    totalKg: 200,
    minOrderKg: 5,
    pricePerKg: 40,
    deliveryCharge: 80,
    status: "open",
  },
  {
    crop: 5,
    operator: 1,
    title: "Riverbank BRRI Dhan - Season Lot",
    description: "Sun-dried paddy, bagged in 50 kg sacks.",
    district: "Chattogram",
    harvestInDays: 30,
    totalKg: 1000,
    minOrderKg: 25,
    pricePerKg: 75,
    deliveryCharge: 200,
    status: "open",
  },
  {
    crop: 7,
    operator: 1,
    title: "Riverbank Hilsa - Ice Packed",
    description: "Day-catch hilsa kept on ice until dispatch.",
    district: "Chattogram",
    harvestInDays: 7,
    totalKg: 150,
    minOrderKg: 5,
    pricePerKg: 400,
    deliveryCharge: 150,
    status: "open",
  },
  {
    crop: 8,
    operator: 0,
    title: "Sunrise Raw Honey - Jar Lot",
    description: "Raw honey bottled in food-grade jars.",
    district: "Rajshahi",
    harvestInDays: 21,
    totalKg: 80,
    minOrderKg: 2,
    pricePerKg: 900,
    deliveryCharge: 100,
    status: "open",
  },
  {
    crop: 10,
    operator: 1,
    title: "Riverbank Turmeric - Dried Fingers",
    description: "Cleaned and sun-dried turmeric fingers.",
    district: "Chattogram",
    harvestInDays: 25,
    totalKg: 300,
    minOrderKg: 10,
    pricePerKg: 120,
    deliveryCharge: 90,
    status: "open",
  },
  {
    crop: 3,
    operator: 0,
    title: "Sunrise Potato - Sold Out Lot",
    description: "Pre-order lot that sold out ahead of harvest.",
    district: "Rajshahi",
    harvestInDays: 14,
    totalKg: 400,
    minOrderKg: 20,
    pricePerKg: 25,
    deliveryCharge: 70,
    status: "open",
  },
  {
    crop: 1,
    operator: 1,
    title: "Riverbank Guava - In Transit",
    description: "Packed guavas currently with the courier.",
    district: "Chattogram",
    harvestInDays: -3,
    totalKg: 250,
    minOrderKg: 10,
    pricePerKg: 55,
    deliveryCharge: 60,
    status: "dispatched",
  },
  {
    crop: 6,
    operator: 0,
    title: "Sunrise Wheat - Delivered Lot",
    description: "Winter wheat already handed to the buyer.",
    district: "Rajshahi",
    harvestInDays: -10,
    totalKg: 600,
    minOrderKg: 25,
    pricePerKg: 45,
    deliveryCharge: 150,
    status: "delivered",
  },
  {
    crop: 9,
    operator: 1,
    title: "Riverbank Milk - Delivered Lot",
    description: "Daily milk lot delivered to the buyer.",
    district: "Chattogram",
    harvestInDays: -5,
    totalKg: 120,
    minOrderKg: 5,
    pricePerKg: 60,
    deliveryCharge: 50,
    status: "delivered",
  },
  {
    crop: 11,
    operator: 0,
    title: "Sunrise Chili - Cancelled Lot",
    description: "Lot cancelled by the buyer before dispatch.",
    district: "Rajshahi",
    harvestInDays: -2,
    totalKg: 180,
    minOrderKg: 5,
    pricePerKg: 150,
    deliveryCharge: 90,
    status: "cancelled",
  },
];

type OrderInput = {
  batch: number;
  quantityKg: number;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  // Present when the order has a payment attempt on record.
  payment?: PaymentAttemptStatus;
};

// Every order status, payment status and payment attempt status appears once.
const orderInputs: OrderInput[] = [
  {
    batch: 0,
    quantityKg: 50,
    status: "confirmed",
    paymentStatus: "paid",
    payment: "VALID",
  },
  {
    batch: 1,
    quantityKg: 30,
    status: "pending",
    paymentStatus: "unpaid",
    payment: "FAILED",
  },
  {
    batch: 3,
    quantityKg: 20,
    status: "failed",
    paymentStatus: "unpaid",
    payment: "CANCELLED",
  },
  { batch: 4, quantityKg: 10, status: "pending", paymentStatus: "unpaid" },
  {
    batch: 6,
    quantityKg: 250,
    status: "confirmed",
    paymentStatus: "paid",
    payment: "VALID",
  },
  {
    batch: 6,
    quantityKg: 150,
    status: "confirmed",
    paymentStatus: "paid",
    payment: "VALID",
  },
  {
    batch: 7,
    quantityKg: 100,
    status: "dispatched",
    paymentStatus: "paid",
    payment: "VALID",
  },
  {
    batch: 8,
    quantityKg: 200,
    status: "delivered",
    paymentStatus: "paid",
    payment: "VALID",
  },
  {
    batch: 9,
    quantityKg: 40,
    status: "delivered",
    paymentStatus: "paid",
    payment: "VALID",
  },
  {
    batch: 10,
    quantityKg: 50,
    status: "cancelled",
    paymentStatus: "refund_pending",
    payment: "VALID",
  },
];

type CropFixture = ICrop & { _id: string };
type BatchFixture = Omit<IBatch, "cropId"> & { _id: string; cropId: string };
type OrderFixture = Omit<IOrder, "batchId"> & {
  _id: string;
  batchId: string;
};
type PaymentFixture = Omit<IPayment, "orderId" | "batchId"> & {
  _id: string;
  orderId: string;
  batchId: string;
};

type DemoFixtures = {
  crops: CropFixture[];
  batches: BatchFixture[];
  orders: OrderFixture[];
  payments: PaymentFixture[];
};

// Builds the whole fixture set in memory, so stock, prices and references
// always agree with each other before anything is written.
function buildFixtures(): DemoFixtures {
  const crops: CropFixture[] = cropInputs.map((crop, index): CropFixture => ({
    _id: fixtureHex(1, index),
    ...crop,
    image: demoImage(crop.name),
    isActive: true,
    createdAt: CROP_CREATED_AT,
  }));

  const harvestDate = (days: number): Date => {
    const date = new Date();
    date.setDate(date.getDate() + days);
    return date;
  };

  // Stock is filled in once the order list exists.
  const batchCores: Omit<BatchFixture, "availableKg">[] = batchInputs.map(
    (batch, index): Omit<BatchFixture, "availableKg"> => {
      const crop = crops[batch.crop];
      const operator = demoUsers[batch.operator];
      return {
        _id: fixtureHex(2, index),
        cropId: crop._id,
        cropName: crop.name,
        title: batch.title,
        description: batch.description,
        image: crop.image,
        district: batch.district,
        category: crop.category,
        harvestDate: harvestDate(batch.harvestInDays),
        totalKg: batch.totalKg,
        minOrderKg: batch.minOrderKg,
        pricePerKg: batch.pricePerKg,
        deliveryCharge: batch.deliveryCharge,
        operatorName: operator.name,
        operatorEmail: operator.email,
        farmName: operator.farmName ?? "",
        status: batch.status,
        createdAt: BATCH_CREATED_AT,
      };
    },
  );

  const orders: OrderFixture[] = [];
  const payments: PaymentFixture[] = [];

  orderInputs.forEach((input, index) => {
    const batch = batchCores[input.batch];
    const totalAmount =
      input.quantityKg * batch.pricePerKg + batch.deliveryCharge;
    const orderId = fixtureHex(3, index);

    orders.push({
      _id: orderId,
      batchId: batch._id,
      batchTitle: batch.title,
      cropName: batch.cropName,
      image: batch.image,
      harvestDate: batch.harvestDate,
      operatorEmail: batch.operatorEmail,
      farmName: batch.farmName,
      buyerName: BUYER_NAME,
      buyerEmail: BUYER_EMAIL,
      buyerPhone: BUYER_PHONE,
      deliveryAddress: DELIVERY_ADDRESS,
      deliveryDistrict: DELIVERY_DISTRICT,
      quantityKg: input.quantityKg,
      pricePerKg: batch.pricePerKg,
      deliveryCharge: batch.deliveryCharge,
      totalAmount,
      status: input.status,
      paymentStatus: input.paymentStatus,
      createdAt: ORDER_CREATED_AT,
    });

    if (input.payment) {
      const paymentIndex = payments.length;
      const number = String(paymentIndex + 1).padStart(4, "0");
      payments.push({
        _id: fixtureHex(4, paymentIndex),
        orderId,
        batchId: batch._id,
        tranId: `DEMO-TRX-${number}`,
        // Only successful payments get a validation id from a gateway.
        valId: input.payment === "VALID" ? `DEMO-VAL-${number}` : "",
        amount: totalAmount,
        currency: "BDT",
        status: input.payment,
        cardType: "VISA",
        buyerEmail: BUYER_EMAIL,
        operatorEmail: batch.operatorEmail,
        cropName: batch.cropName,
        createdAt: ORDER_CREATED_AT,
      });
    }
  });

  const consumed = new Map<string, number>();
  for (const order of orders) {
    // Cancelled and failed orders give their stock back.
    if (order.status === "cancelled" || order.status === "failed") continue;
    consumed.set(
      order.batchId,
      (consumed.get(order.batchId) ?? 0) + order.quantityKg,
    );
  }

  const batches: BatchFixture[] = batchCores.map((batch): BatchFixture => {
    const availableKg = batch.totalKg - (consumed.get(batch._id) ?? 0);
    if (availableKg < 0) {
      throw new Error(`Demo batch "${batch.title}" would oversell its stock.`);
    }
    return { ...batch, availableKg };
  });

  const available = batches.filter(
    (batch) => batch.status === "open" && batch.availableKg > 0,
  );
  if (available.length < 6) {
    throw new Error(
      `Demo seed needs 6 available batches, got ${available.length}.`,
    );
  }
  if (available.some((batch) => batch.harvestDate.getTime() <= Date.now())) {
    throw new Error("Every available demo batch needs a future harvest date.");
  }

  return { crops, batches, orders, payments };
}

// Read before anything heavier is imported, so a refused run never opens a
// database connection.
function readSettings(): string {
  if (process.env.NODE_ENV === "production") {
    throw new Error("seed:demo is blocked when NODE_ENV=production.");
  }
  if (process.env.SEED_DEMO !== "true") {
    throw new Error("Set SEED_DEMO=true to run the demo seed.");
  }

  const demoPassword = process.env.DEMO_PASSWORD ?? "";
  if (!demoPassword) {
    throw new Error("Missing required environment variable: DEMO_PASSWORD");
  }
  // Same rules BetterAuth applies on sign-up.
  if (
    demoPassword.length < 6 ||
    !/[A-Z]/.test(demoPassword) ||
    !/[a-z]/.test(demoPassword)
  ) {
    throw new Error(
      "DEMO_PASSWORD must be at least 6 characters and include an uppercase and a lowercase letter",
    );
  }

  return demoPassword;
}

type CountKey = "users" | "crops" | "batches" | "orders" | "payments";
type Counts = Record<CountKey, { created: number; existing: number }>;

// Inserts only when nothing matches, so a second run never duplicates a row.
async function insertFixture(
  db: Db,
  counts: Counts,
  key: CountKey,
  collection: string,
  filter: Document,
  document: Document,
  collation?: CollationOptions,
): Promise<void> {
  const existing = await db
    .collection(collection)
    .findOne(filter, collation ? { collation } : undefined);
  if (existing) {
    counts[key].existing += 1;
    return;
  }
  await db.collection(collection).insertOne(document);
  counts[key].created += 1;
}

type BetterAuthIndex = {
  table: string;
  key: Record<string, 1>;
  name: string;
  unique: boolean;
};

// Same list as seedAdmin.ts: each script keeps its own copy so importing one
// never runs the other.
const betterAuthIndexes: BetterAuthIndex[] = [
  { table: "users", key: { email: 1 }, name: "users_email_uidx", unique: true },
  {
    table: "session",
    key: { token: 1 },
    name: "session_token_uidx",
    unique: true,
  },
  {
    table: "session",
    key: { userId: 1 },
    name: "session_userId_idx",
    unique: false,
  },
  {
    table: "account",
    key: { userId: 1 },
    name: "account_userId_idx",
    unique: false,
  },
  {
    table: "verification",
    key: { identifier: 1 },
    name: "verification_identifier_idx",
    unique: false,
  },
];

// BetterAuth starts its index work in the background and offers no promise for
// it, so the same idempotent createIndex calls are awaited before closing.
async function completeBetterAuthIndexes(db: Db): Promise<void> {
  for (const index of betterAuthIndexes) {
    await db
      .collection(index.table)
      .createIndex(index.key, { name: index.name, unique: index.unique });
  }

  const tables = [...new Set(betterAuthIndexes.map((index) => index.table))];
  const missing: string[] = [];
  for (const table of tables) {
    const present = new Set(
      (await db.collection(table).indexes()).map((entry) => entry.name),
    );
    for (const index of betterAuthIndexes) {
      if (index.table === table && !present.has(index.name)) {
        missing.push(index.name);
      }
    }
  }
  if (missing.length > 0) {
    throw new Error(
      `Required BetterAuth indexes are missing: ${missing.join(", ")}.`,
    );
  }
}

// Loaded only after readSettings() passes, so a refused run never opens MongoDB.
async function seedDemo(demoPassword: string): Promise<void> {
  const { connectDatabase, db, mongoClient } =
    await import("../config/database.js");

  await connectDatabase();

  let failure: unknown;
  let betterAuthStarted = false;

  try {
    const { ObjectId } = await import("mongodb");
    const fixtures = buildFixtures();
    const counts: Counts = {
      users: { created: 0, existing: 0 },
      crops: { created: 0, existing: 0 },
      batches: { created: 0, existing: 0 },
      orders: { created: 0, existing: 0 },
      payments: { created: 0, existing: 0 },
    };

    const emails = demoUsers.map((user) => user.email);
    const found = await db
      .collection("users")
      .find({ email: { $in: emails } }, { projection: { email: 1 } })
      .toArray();
    const existingEmails = new Set(found.map((doc) => String(doc.email)));
    const missingUsers = demoUsers.filter(
      (user) => !existingEmails.has(user.email),
    );
    counts.users.existing = demoUsers.length - missingUsers.length;

    if (missingUsers.length > 0) {
      const { auth } = await import("../lib/auth.js");
      betterAuthStarted = true;
      // Context creation is what starts BetterAuth's background index work.
      await auth.$context;

      for (const user of missingUsers) {
        // Sign-up through BetterAuth so the password is hashed properly.
        if (user.farmName) {
          await auth.api.signUpEmail({
            body: {
              name: user.name,
              email: user.email,
              password: demoPassword,
              role: "operator",
              farmName: user.farmName,
            },
          });
        } else {
          await auth.api.signUpEmail({
            body: {
              name: user.name,
              email: user.email,
              password: demoPassword,
            },
          });
        }
        counts.users.created += 1;
        console.log(`Created demo account ${user.email}.`);
      }
    }

    // Flags BetterAuth will not keep on its own; only our reserved demo
    // accounts are touched, and only when the flag is not already right.
    for (const user of demoUsers) {
      if (user.farmName) {
        const result = await db
          .collection("users")
          .updateOne(
            { email: user.email, role: { $ne: "operator" } },
            { $set: { role: "operator" } },
          );
        if (result.matchedCount > 0) {
          console.log(`Set ${user.email} role to operator.`);
        }
      }
      if (user.verified) {
        const result = await db
          .collection("users")
          .updateOne(
            { email: user.email, isVerified: { $ne: true } },
            { $set: { isVerified: true } },
          );
        if (result.matchedCount > 0) {
          console.log(`Marked ${user.email} as verified.`);
        }
      }
    }

    // Crop name is unique without regard to case, so the check matches that.
    const nameCollation: CollationOptions = { locale: "en", strength: 2 };
    const cropIds = new Map<string, string>();
    for (const crop of fixtures.crops) {
      const _id = new ObjectId(crop._id);
      await insertFixture(
        db,
        counts,
        "crops",
        "crops",
        { $or: [{ _id }, { name: crop.name }] },
        { ...crop, _id },
        nameCollation,
      );
      // A crop that already existed under another id still has to be the one
      // the batches below point at.
      const stored = await db
        .collection("crops")
        .findOne(
          { name: crop.name },
          { projection: { _id: 1 }, collation: nameCollation },
        );
      cropIds.set(crop.name, stored ? String(stored._id) : crop._id);
    }

    for (const batch of fixtures.batches) {
      const cropId = cropIds.get(batch.cropName) ?? batch.cropId;
      await insertFixture(
        db,
        counts,
        "batches",
        "batches",
        { _id: new ObjectId(batch._id) },
        {
          ...batch,
          _id: new ObjectId(batch._id),
          cropId: new ObjectId(cropId),
        },
      );
    }

    for (const order of fixtures.orders) {
      await insertFixture(
        db,
        counts,
        "orders",
        "orders",
        { _id: new ObjectId(order._id) },
        {
          ...order,
          _id: new ObjectId(order._id),
          batchId: new ObjectId(order.batchId),
        },
      );
    }

    for (const payment of fixtures.payments) {
      await insertFixture(
        db,
        counts,
        "payments",
        "payments",
        {
          $or: [{ _id: new ObjectId(payment._id) }, { tranId: payment.tranId }],
        },
        {
          ...payment,
          _id: new ObjectId(payment._id),
          orderId: new ObjectId(payment.orderId),
          batchId: new ObjectId(payment.batchId),
        },
      );
    }

    console.log(
      `Demo seed complete: users ${counts.users.created} new/${counts.users.existing} existing, ` +
        `crops ${counts.crops.created} new/${counts.crops.existing} existing, ` +
        `batches ${counts.batches.created} new/${counts.batches.existing} existing, ` +
        `orders ${counts.orders.created} new/${counts.orders.existing} existing, ` +
        `payments ${counts.payments.created} new/${counts.payments.existing} existing.`,
    );
  } catch (error) {
    failure = error;
  } finally {
    // Index work started above settles here, before the client closes.
    if (betterAuthStarted) {
      try {
        await completeBetterAuthIndexes(db);
      } catch (error) {
        failure ??= error;
      }
    }
    // Runs only when the connection above was actually opened.
    await mongoClient.close().catch(() => undefined);
  }

  if (failure !== undefined) throw failure;
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/mongodb(\+srv)?:\/\/\S+/gi, "[redacted]");
}

async function run(): Promise<void> {
  let demoPassword: string;
  try {
    demoPassword = readSettings();
  } catch (error) {
    console.error(`seed:demo failed: ${errorMessage(error)}`);
    process.exitCode = 1;
    return;
  }

  try {
    await seedDemo(demoPassword);
  } catch (error) {
    console.error(`seed:demo failed: ${errorMessage(error)}`);
    process.exitCode = 1;
  }
}

void run();
