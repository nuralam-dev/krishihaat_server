import type { Db } from "mongodb";

const DATABASE = "krishihaat_stripe_test";
export const STRIPE_TEST_FIXTURE = {
  cropId: "737472697065746573740001",
  batchId: "737472697065746573740002",
  cropName: "Stripe Test Mango",
  batchTitle: "Stripe Integration Test Batch",
  buyer: {
    name: "Stripe Test Buyer",
    email: "stripe-test.buyer@example.com",
    role: "user" as const,
  },
  operator: {
    name: "Stripe Test Operator",
    email: "stripe-test.operator@example.com",
    role: "operator" as const,
    farmName: "Stripe Test Farm",
  },
};

class FixtureError extends Error {}

export function readStripeTestSettings(
  args: string[],
  environment: NodeJS.ProcessEnv,
) {
  if (environment.NODE_ENV === "production")
    throw new FixtureError("Stripe test fixtures cannot run in production.");
  if (environment.MONGODB_DB_NAME !== DATABASE)
    throw new FixtureError(
      "MONGODB_DB_NAME must equal krishihaat_stripe_test.",
    );
  if (!args.includes("--apply") || args.some((arg) => arg !== "--apply"))
    throw new FixtureError(
      "Pass --apply explicitly to create Stripe test fixtures.",
    );
  const passwords = {
    buyer: environment.STRIPE_TEST_BUYER_PASSWORD ?? "",
    operator: environment.STRIPE_TEST_OPERATOR_PASSWORD ?? "",
  };
  for (const [role, password] of Object.entries(passwords)) {
    if (
      password.length < 6 ||
      password.length > 128 ||
      !/[A-Z]/.test(password) ||
      !/[a-z]/.test(password)
    )
      throw new FixtureError(
        `STRIPE_TEST_${role.toUpperCase()}_PASSWORD must contain 6–128 characters, including uppercase and lowercase letters.`,
      );
  }
  return passwords;
}

// BetterAuth begins these builds in the background. Await the same index
// definitions used by the existing admin/demo seeds before closing the client.
async function completeAuthIndexes(db: Db) {
  const indexes: Array<[string, string, string, boolean]> = [
    ["users", "email", "users_email_uidx", true],
    ["session", "token", "session_token_uidx", true],
    ["session", "userId", "session_userId_idx", false],
    ["account", "userId", "account_userId_idx", false],
    ["verification", "identifier", "verification_identifier_idx", false],
  ];
  const results = await Promise.allSettled(
    indexes.map(([table, field, name, unique]) =>
      db.collection(table).createIndex({ [field]: 1 }, { name, unique }),
    ),
  );
  const failure = results.find((result) => result.status === "rejected");
  if (failure?.status === "rejected") throw failure.reason;
}

export async function seedStripeTest(
  args: string[],
  environment: NodeJS.ProcessEnv,
): Promise<void> {
  // No runtime database, auth or model imports until every guard passes.
  const passwords = readStripeTestSettings(args, environment);
  const { connectDatabase, db, mongoClient } =
    await import("../config/database.js");
  let authStarted = false;
  try {
    if (db.databaseName !== DATABASE)
      throw new FixtureError(
        "Shared database selection does not match krishihaat_stripe_test.",
      );
    await connectDatabase();
    const { ObjectId } = await import("mongodb");
    const cropId = new ObjectId(STRIPE_TEST_FIXTURE.cropId);
    const batchId = new ObjectId(STRIPE_TEST_FIXTURE.batchId);
    const users = db.collection("users");
    const definitions = [
      STRIPE_TEST_FIXTURE.buyer,
      STRIPE_TEST_FIXTURE.operator,
    ];
    // Preflight collisions before importing BetterAuth or writing any fixture.
    const existingUsers = await Promise.all(
      definitions.map((user) => users.findOne({ email: user.email })),
    );
    for (const [index, existing] of existingUsers.entries()) {
      const intended = definitions[index];
      if (
        existing &&
        (existing.name !== intended.name ||
          existing.role !== intended.role ||
          (intended.role === "operator" &&
            existing.farmName !== intended.farmName))
      )
        throw new FixtureError(
          "A reserved Stripe test account conflicts with an existing account; no account was changed.",
        );
    }
    const existingCrop = await db
      .collection("crops")
      .findOne(
        { $or: [{ _id: cropId }, { name: STRIPE_TEST_FIXTURE.cropName }] },
        { collation: { locale: "en", strength: 2 } },
      );
    if (
      existingCrop &&
      (String(existingCrop._id) !== String(cropId) ||
        existingCrop.name !== STRIPE_TEST_FIXTURE.cropName ||
        existingCrop.category !== "Fruit")
    )
      throw new FixtureError(
        "Reserved Stripe test crop conflicts with an existing record.",
      );
    const existingBatch = await db
      .collection("batches")
      .findOne({ _id: batchId });
    if (
      existingBatch &&
      (existingBatch.title !== STRIPE_TEST_FIXTURE.batchTitle ||
        String(existingBatch.cropId) !== String(cropId) ||
        existingBatch.operatorEmail !== STRIPE_TEST_FIXTURE.operator.email)
    )
      throw new FixtureError(
        "Reserved Stripe test batch conflicts with an existing record.",
      );

    // Validate against the existing models and await their index work.
    const { Crop } = await import("../modules/crop/crop.model.js");
    const { Batch } = await import("../modules/batch/batch.model.js");
    const now = new Date();
    const image = "https://placehold.co/600x400?text=Stripe+Test+Mango";
    const crop = new Crop({
      _id: cropId,
      name: STRIPE_TEST_FIXTURE.cropName,
      category: "Fruit",
      image,
      season: "Summer",
      description: "Isolated Stripe integration test crop.",
      isActive: true,
      createdAt: now,
    });
    const batch = new Batch({
      _id: batchId,
      cropId,
      cropName: STRIPE_TEST_FIXTURE.cropName,
      title: STRIPE_TEST_FIXTURE.batchTitle,
      category: "Fruit",
      image,
      description: "Isolated Stripe integration test batch.",
      district: "Dhaka",
      harvestDate: new Date(now.getTime() + 30 * 86400000),
      totalKg: 100,
      availableKg: 100,
      minOrderKg: 1,
      pricePerKg: 100,
      deliveryCharge: 0,
      operatorName: STRIPE_TEST_FIXTURE.operator.name,
      operatorEmail: STRIPE_TEST_FIXTURE.operator.email,
      farmName: STRIPE_TEST_FIXTURE.operator.farmName,
      status: "open",
      createdAt: now,
    });
    const validation = await Promise.allSettled([
      crop.validate(),
      batch.validate(),
      Crop.init(),
      Batch.init(),
    ]);
    const invalid = validation.find((result) => result.status === "rejected");
    if (invalid?.status === "rejected") throw invalid.reason;

    const { auth } = await import("../lib/auth.js");
    authStarted = true;
    await auth.$context;
    await completeAuthIndexes(db);
    for (const [index, user] of definitions.entries()) {
      if (!existingUsers[index]) {
        await auth.api.signUpEmail({
          body: {
            ...user,
            password:
              user.role === "user" ? passwords.buyer : passwords.operator,
          },
        });
      }
    }
    // Verification is server-controlled, so update only the reserved operator,
    // matching its identity and role. Never reset existing account passwords.
    const verified = await users.updateOne(
      {
        email: STRIPE_TEST_FIXTURE.operator.email,
        name: STRIPE_TEST_FIXTURE.operator.name,
        role: "operator",
        farmName: STRIPE_TEST_FIXTURE.operator.farmName,
      },
      { $set: { isVerified: true } },
    );
    if (verified.matchedCount !== 1)
      throw new FixtureError("Stripe test operator verification failed.");

    // Deterministic IDs and insert-only updates keep reruns from resetting
    // stock, harvest dates, or any integration-test state.
    await Crop.updateOne(
      { _id: cropId },
      { $setOnInsert: crop.toObject() },
      { upsert: true, runValidators: true },
    );
    await Batch.updateOne(
      { _id: batchId },
      { $setOnInsert: batch.toObject() },
      { upsert: true, runValidators: true },
    );
  } finally {
    try {
      if (authStarted) await completeAuthIndexes(db);
    } finally {
      await mongoClient.close();
    }
  }
}

export async function runStripeTestSeed(
  args = process.argv.slice(2),
  environment = process.env,
): Promise<void> {
  try {
    await seedStripeTest(args, environment);
    console.log(
      `Stripe test fixtures ready: buyer ${STRIPE_TEST_FIXTURE.buyer.email}, operator ${STRIPE_TEST_FIXTURE.operator.email}, batch ${STRIPE_TEST_FIXTURE.batchId}.`,
    );
  } catch (error) {
    // Driver/auth errors can contain URIs, request bodies or passwords.
    console.error(
      error instanceof FixtureError
        ? error.message
        : "Stripe test fixture setup failed; no credentials were logged.",
    );
    process.exitCode = 1;
  }
}
