import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const mocks = vi.hoisted(() => {
  const rows: Record<string, Row[]> = {};
  const indexes = vi.fn(async () => "index");
  const connect = vi.fn(async () => {});
  const close = vi.fn(async () => {});
  function match(row: Row, filter: Row): boolean {
    return Object.entries(filter).every(([key, value]) =>
      key === "$or"
        ? (value as Row[]).some((part) => match(row, part))
        : String(row[key]) === String(value),
    );
  }
  const collection = vi.fn((name: string) => {
    if (
      ![
        "users",
        "crops",
        "batches",
        "session",
        "account",
        "verification",
      ].includes(name)
    )
      throw new Error("Forbidden collection");
    const data = (rows[name] ??= []);
    return {
      findOne: vi.fn(
        async (filter: Row) => data.find((row) => match(row, filter)) ?? null,
      ),
      createIndex: indexes,
      updateOne: vi.fn(async (filter: Row, update: { $set: Row }) => {
        const found = data.find((row) => match(row, filter));
        if (found) Object.assign(found, update.$set);
        return { matchedCount: found ? 1 : 0 };
      }),
    };
  });
  const signup = vi.fn(async ({ body }: { body: Row }) => {
    // Mimic BetterAuth retaining account identity but hashing separately.
    const { password: _password, ...user } = body;
    void _password;
    (rows.users ??= []).push({
      ...user,
      _id: String(rows.users.length + 1),
      isVerified: false,
    });
    return { user: { id: String(rows.users.length) } };
  });
  function model(name: string) {
    return class {
      constructor(private doc: Row) {}
      validate = vi.fn(async () => {});
      toObject() {
        return this.doc;
      }
      static init = vi.fn(async () => {});
      static updateOne = vi.fn(
        async (filter: Row, update: { $setOnInsert: Row }) => {
          const data = (rows[name] ??= []);
          if (!data.some((row) => match(row, filter)))
            data.push({ ...update.$setOnInsert });
          return { matchedCount: 1 };
        },
      );
    };
  }
  return {
    rows,
    indexes,
    connect,
    close,
    collection,
    signup,
    db: { databaseName: "krishihaat_stripe_test", collection },
    Crop: model("crops"),
    Batch: model("batches"),
  };
});
vi.mock("../config/database.js", () => ({
  connectDatabase: mocks.connect,
  db: mocks.db,
  mongoClient: { close: mocks.close },
}));
vi.mock("../lib/auth.js", () => ({
  auth: { $context: Promise.resolve({}), api: { signUpEmail: mocks.signup } },
}));
vi.mock("../modules/crop/crop.model.js", () => ({ Crop: mocks.Crop }));
vi.mock("../modules/batch/batch.model.js", () => ({ Batch: mocks.Batch }));

import {
  readStripeTestSettings,
  runStripeTestSeed,
  seedStripeTest,
  STRIPE_TEST_FIXTURE,
} from "./stripe-test-fixtures.js";

const settings = {
  NODE_ENV: "test",
  MONGODB_DB_NAME: "krishihaat_stripe_test",
  STRIPE_TEST_BUYER_PASSWORD: "LocalBuyerPassword",
  STRIPE_TEST_OPERATOR_PASSWORD: "LocalOperatorPassword",
};
let exitCode: typeof process.exitCode;
beforeEach(() => {
  vi.clearAllMocks();
  for (const key of Object.keys(mocks.rows)) delete mocks.rows[key];
  mocks.db.databaseName = "krishihaat_stripe_test";
  exitCode = process.exitCode;
});
afterEach(() => {
  process.exitCode = exitCode;
  vi.restoreAllMocks();
});

describe("isolated Stripe fixture guards", () => {
  it.each([
    [{ ...settings, NODE_ENV: "production" }, ["--apply"]],
    [{ ...settings, MONGODB_DB_NAME: "krishihaat" }, ["--apply"]],
    [{ ...settings, MONGODB_DB_NAME: undefined }, ["--apply"]],
    [settings, []],
    [settings, ["--apply", "--unexpected"]],
    [{ ...settings, STRIPE_TEST_BUYER_PASSWORD: "" }, ["--apply"]],
    [{ ...settings, STRIPE_TEST_OPERATOR_PASSWORD: "lowercase" }, ["--apply"]],
  ] as const)(
    "refuses unsafe settings without loading the DB",
    async (environment, args) => {
      await expect(seedStripeTest([...args], environment)).rejects.toThrow();
      expect(mocks.connect).not.toHaveBeenCalled();
      expect(mocks.collection).not.toHaveBeenCalled();
      expect(mocks.signup).not.toHaveBeenCalled();
      expect(mocks.Crop.updateOne).not.toHaveBeenCalled();
      expect(mocks.Batch.updateOne).not.toHaveBeenCalled();
    },
  );
  it("checks the actual shared DB selection before connecting or writing", async () => {
    mocks.db.databaseName = "krishihaat";
    await expect(seedStripeTest(["--apply"], settings)).rejects.toThrow(
      "Shared database selection",
    );
    expect(mocks.connect).not.toHaveBeenCalled();
    expect(mocks.collection).not.toHaveBeenCalled();
    expect(mocks.close).toHaveBeenCalledOnce();
  });
  it("does not trim or substitute supplied passwords", () => {
    const password = "  TestPassword  ";
    expect(
      readStripeTestSettings(["--apply"], {
        ...settings,
        STRIPE_TEST_BUYER_PASSWORD: password,
      }).buyer,
    ).toBe(password);
  });
});

describe("mocked Stripe fixture application", () => {
  it("creates the exact fixture without orders or payments", async () => {
    const before = Date.now();
    await seedStripeTest(["--apply"], settings);
    expect(mocks.rows.users).toHaveLength(2);
    expect(
      mocks.rows.users.find((user) => user.role === "operator"),
    ).toMatchObject({
      email: STRIPE_TEST_FIXTURE.operator.email,
      isVerified: true,
      farmName: STRIPE_TEST_FIXTURE.operator.farmName,
    });
    expect(mocks.rows.users.find((user) => user.role === "user")?.email).toBe(
      STRIPE_TEST_FIXTURE.buyer.email,
    );
    expect(mocks.rows.crops).toHaveLength(1);
    expect(mocks.rows.batches).toHaveLength(1);
    expect(mocks.rows.batches[0]).toMatchObject({
      status: "open",
      totalKg: 100,
      availableKg: 100,
      minOrderKg: 1,
      pricePerKg: 100,
      deliveryCharge: 0,
    });
    expect(
      (mocks.rows.batches[0].harvestDate as Date).getTime(),
    ).toBeGreaterThan(before);
    expect(String(mocks.rows.batches[0].cropId)).toBe(
      STRIPE_TEST_FIXTURE.cropId,
    );
    expect(mocks.rows).not.toHaveProperty("orders");
    expect(mocks.rows).not.toHaveProperty("payments");
    expect(mocks.signup).toHaveBeenCalledTimes(2);
    expect(mocks.close).toHaveBeenCalledOnce();
  });
  it("is idempotent and preserves unrelated records, passwords and consumed stock", async () => {
    const unrelated = {
      _id: "other",
      name: "Other",
      email: "other@example.com",
      role: "admin",
    };
    mocks.rows.users = [unrelated];
    await seedStripeTest(["--apply"], settings);
    mocks.rows.batches[0].availableKg = 95;
    const harvest = mocks.rows.batches[0].harvestDate;
    await seedStripeTest(["--apply"], settings);
    expect(mocks.signup).toHaveBeenCalledTimes(2);
    expect(mocks.rows.users).toHaveLength(3);
    expect(mocks.rows.users[0]).toEqual(unrelated);
    expect(mocks.rows.crops).toHaveLength(1);
    expect(mocks.rows.batches).toHaveLength(1);
    expect(mocks.rows.batches[0].availableKg).toBe(95);
    expect(mocks.rows.batches[0].harvestDate).toBe(harvest);
    expect(mocks.close).toHaveBeenCalledTimes(2);
  });
  it("refuses reserved account collisions before writes", async () => {
    mocks.rows.users = [
      { ...STRIPE_TEST_FIXTURE.operator, name: "Someone Else", _id: "other" },
    ];
    const before = { ...mocks.rows.users[0] };
    await expect(seedStripeTest(["--apply"], settings)).rejects.toThrow(
      "conflicts",
    );
    expect(mocks.rows.users[0]).toEqual(before);
    expect(mocks.indexes).not.toHaveBeenCalled();
    expect(mocks.signup).not.toHaveBeenCalled();
    expect(mocks.close).toHaveBeenCalledOnce();
  });
  it("refuses fixture crop collisions before writes", async () => {
    mocks.rows.crops = [{ _id: "other", name: STRIPE_TEST_FIXTURE.cropName }];
    await expect(seedStripeTest(["--apply"], settings)).rejects.toThrow(
      "crop conflicts",
    );
    expect(mocks.indexes).not.toHaveBeenCalled();
    expect(mocks.signup).not.toHaveBeenCalled();
    expect(mocks.close).toHaveBeenCalledOnce();
  });
  it("closes after connection failure", async () => {
    mocks.connect.mockRejectedValueOnce(new Error("private connection error"));
    await expect(seedStripeTest(["--apply"], settings)).rejects.toThrow();
    expect(mocks.close).toHaveBeenCalledOnce();
  });
  it("never prints driver/auth errors containing secrets and closes on failure", async () => {
    mocks.signup.mockRejectedValueOnce(
      new Error("mongodb://private credentials and passwords"),
    );
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await runStripeTestSeed(["--apply"], settings);
    expect(log).toHaveBeenCalledWith(
      "Stripe test fixture setup failed; no credentials were logged.",
    );
    expect(process.exitCode).toBe(1);
    expect(mocks.close).toHaveBeenCalledOnce();
  });
});
