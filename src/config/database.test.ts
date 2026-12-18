import mongoose from "mongoose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("dotenv/config", () => ({}));
const info = vi.hoisted(() => vi.fn());
vi.mock("pino", () => ({ default: () => ({ info }) }));

beforeEach(() => {
  vi.resetModules();
  info.mockClear();
  // Use synthetic values only; never load .env or connect to MongoDB.
  for (const [key, value] of Object.entries({
    MONGODB_URI: "mongodb://test-user:test-password@localhost/uri_database",
    BETTER_AUTH_SECRET: "local-test-secret-with-at-least-32-characters",
    BETTER_AUTH_URL: "http://localhost:5000",
    GOOGLE_CLIENT_ID: "",
    GOOGLE_CLIENT_SECRET: "",
    SSLCOMMERZ_STORE_ID: "",
    SSLCOMMERZ_STORE_PASSWORD: "",
    SSLCOMMERZ_IS_SANDBOX: "true",
    STRIPE_SECRET_KEY: "",
    STRIPE_WEBHOOK_SECRET: "",
  }))
    vi.stubEnv(key, value);
  vi.stubEnv("MONGODB_DB_NAME", undefined);
  vi.stubEnv("STRIPE_CHECKOUT_ENABLED", undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("shared database configuration", () => {
  it.each([
    [undefined, "krishihaat"],
    ["krishihaat_stripe_test", "krishihaat_stripe_test"],
    [" custom_database ", "custom_database"],
  ])(
    "selects %s for both BetterAuth and Mongoose",
    async (configured, expected) => {
      vi.stubEnv("MONGODB_DB_NAME", configured);
      const { env } = await import("./env.js");
      const { mongoClient, db, connectDatabase } =
        await import("./database.js");
      expect(env.MONGODB_DB_NAME).toBe(expected);
      expect(env.STRIPE_CHECKOUT_ENABLED).toBe(false);
      // This exported Db is supplied to BetterAuth's adapter. It shares the
      // same client and selection that Mongoose receives through setClient.
      expect(db.databaseName).toBe(expected);
      expect(mongoClient.db().databaseName).toBe(expected);
      expect(mongoClient.options.serverSelectionTimeoutMS).toBe(10000);
      const connect = vi
        .spyOn(mongoClient, "connect")
        .mockResolvedValue(mongoClient);
      const adopt = vi
        .spyOn(mongoose.connection, "setClient")
        .mockImplementation((client) => {
          expect(client.db().databaseName).toBe(expected);
          return mongoose.connection;
        });
      expect(connect).not.toHaveBeenCalled();
      await connectDatabase();
      expect(connect).toHaveBeenCalledOnce();
      expect(adopt).toHaveBeenCalledWith(mongoClient);
      expect(connect.mock.invocationCallOrder[0]).toBeLessThan(
        adopt.mock.invocationCallOrder[0],
      );
      expect(info).toHaveBeenCalledWith("MongoDB connected");
      expect(JSON.stringify(info.mock.calls)).not.toMatch(
        /test-password|test-user|mongodb:/,
      );
    },
  );

  it("rejects an explicitly empty database name without leaking credentials", async () => {
    vi.stubEnv("MONGODB_DB_NAME", " ");
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("Configuration rejected");
    });
    await expect(import("./env.js")).rejects.toThrow("Configuration rejected");
    expect(JSON.stringify(errorLog.mock.calls)).toContain("MONGODB_DB_NAME");
    expect(JSON.stringify(errorLog.mock.calls)).not.toMatch(
      /test-password|test-user|mongodb:/,
    );
  });

  it("preserves sanitized connection failures and does not adopt a failed client", async () => {
    vi.stubEnv("MONGODB_DB_NAME", "krishihaat_stripe_test");
    const { mongoClient, connectDatabase } = await import("./database.js");
    vi.spyOn(mongoClient, "connect").mockRejectedValue(
      new Error(
        "Unable to connect mongodb://test-user:test-password@localhost/uri_database",
      ),
    );
    const adopt = vi.spyOn(mongoose.connection, "setClient");
    await expect(connectDatabase()).rejects.toThrow(
      "MongoDB connection failed: Unable to connect [redacted-mongodb-uri]",
    );
    expect(adopt).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });
});
