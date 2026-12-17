import "dotenv/config";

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

// Loaded only after the credentials check, so a bad run never opens MongoDB.
async function seedAdmin(credentials: Credentials): Promise<void> {
  const { connectDatabase, db, mongoClient } =
    await import("../config/database.js");

  await connectDatabase();

  try {
    const { ObjectId } = await import("mongodb");
    const { auth } = await import("../lib/auth.js");
    const { name, email, password } = credentials;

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
  } finally {
    // Runs only when the connection above was actually opened.
    await mongoClient.close().catch(() => undefined);
  }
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
