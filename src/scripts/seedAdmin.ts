import "dotenv/config";

import type { Db } from "mongodb";

// The admin credentials are read here only, never by the running server.
function readCredentials(): { name: string; email: string; password: string } {
  const name = process.env.ADMIN_NAME?.trim() ?? "";
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase() ?? "";
  const password = process.env.ADMIN_PASSWORD ?? "";

  const missing: string[] = [];
  if (!name) missing.push("ADMIN_NAME");
  if (!email) missing.push("ADMIN_EMAIL");
  if (!password) missing.push("ADMIN_PASSWORD");
  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variables: ${missing.join(", ")}`,
    );
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("ADMIN_EMAIL must be a valid email address");
  }

  // Same rules BetterAuth applies on sign-up.
  if (
    password.length < 6 ||
    !/[A-Z]/.test(password) ||
    !/[a-z]/.test(password)
  ) {
    throw new Error(
      "ADMIN_PASSWORD must be at least 6 characters and include an uppercase and a lowercase letter",
    );
  }

  return { name, email, password };
}

type Credentials = { name: string; email: string; password: string };

type BetterAuthIndex = {
  table: string;
  key: Record<string, 1>;
  name: string;
  unique: boolean;
};

// The indexes BetterAuth's MongoDB adapter builds for this schema. The adapter
// starts them in the background and offers no promise for that work, so the
// seed repeats the same, idempotent createIndex calls and awaits them itself.
const betterAuthIndexes: BetterAuthIndex[] = [
  {
    table: "users",
    key: { email: 1 },
    name: "users_email_uidx",
    unique: true,
  },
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

// An identical createIndex returns once the index exists, so this also waits
// for a build BetterAuth already started. Fails loudly if one is still absent.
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

// Loaded only after the credentials check, so a bad run never opens MongoDB.
async function seedAdmin(credentials: Credentials): Promise<void> {
  const { connectDatabase, db, mongoClient } =
    await import("../config/database.js");

  await connectDatabase();

  let failure: unknown;
  let betterAuthStarted = false;

  try {
    const { name, email, password } = credentials;

    // Read before BetterAuth is imported, so an existing admin returns without
    // starting any index work in this process.
    const existing = await db.collection("users").findOne({ email });
    if (existing) {
      if (existing.role === "admin") {
        console.log(`Admin already exists for ${email}, nothing to do.`);
        return;
      }
      throw new Error(
        `${email} already belongs to a non-admin user, refusing to change its role.`,
      );
    }

    const { ObjectId } = await import("mongodb");
    const { auth } = await import("../lib/auth.js");
    betterAuthStarted = true;

    // Context creation is what starts BetterAuth's background index work.
    await auth.$context;

    // Sign-up through BetterAuth so the password is hashed properly.
    const result = await auth.api.signUpEmail({
      body: { name, email, password },
    });
    const userId = new ObjectId(result.user.id);

    // Only the user created above is promoted, and only through the shared DB.
    const update = await db
      .collection("users")
      .updateOne({ _id: userId }, { $set: { role: "admin" } });

    if (update.matchedCount !== 1) {
      throw new Error("The new account could not be promoted to admin.");
    }

    console.log(`Admin account created for ${email}.`);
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
  let credentials: Credentials;
  try {
    credentials = readCredentials();
  } catch (error) {
    console.error(`seed:admin failed: ${errorMessage(error)}`);
    process.exitCode = 1;
    return;
  }

  try {
    await seedAdmin(credentials);
  } catch (error) {
    console.error(`seed:admin failed: ${errorMessage(error)}`);
    process.exitCode = 1;
  }
}

void run();
