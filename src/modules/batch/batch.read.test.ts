import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import supertest from "supertest";

import app from "../../app.js";
import { connectDatabase, db, mongoClient } from "../../config/database.js";

const prefix = `S17-${new ObjectId().toHexString()}`;
const cropId = new ObjectId();
const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka" }).format(
  new Date(),
);
const midnight = new Date(`${day}T00:00:00+06:00`);
const fixtures = Array.from({ length: 17 }, (_, index) => ({
  _id: new ObjectId(),
  cropId,
  title: `${prefix} ${index === 1 ? "[literal].*" : `Batch ${index}`}`,
  cropName: `${prefix} Mango`,
  description: "Read API fixture",
  image: "https://example.com/batch.png",
  district: index < 10 ? "Dhaka" : "Khulna",
  category: index < 10 ? "Fruit" : "Vegetable",
  harvestDate: new Date(midnight.getTime() + ((index % 3) + 1) * 86400000),
  totalKg: 100,
  minOrderKg: 1,
  availableKg: index === 0 || index === 16 ? 0 : 100,
  pricePerKg: (index % 4) + 10,
  deliveryCharge: 0,
  operatorName: "S17 Operator",
  operatorEmail: `${prefix}@example.com`,
  farmName: "S17 Farm",
  status: index === 12 ? "dispatched" : index === 13 ? "cancelled" : "open",
  createdAt: new Date(
    `2100-01-${String(Math.floor(index / 2) + 1).padStart(2, "0")}T00:00:00Z`,
  ),
}));
fixtures[14].harvestDate = midnight;
fixtures[15].harvestDate = new Date(midnight.getTime() - 1);
const open = fixtures.filter((batch) => batch.status === "open");
const byNewest = (a: (typeof fixtures)[number], b: (typeof fixtures)[number]) =>
  b.createdAt.getTime() - a.createdAt.getTime() ||
  b._id.toHexString().localeCompare(a._id.toHexString());
const ids = (items: { _id: unknown }[]) =>
  items.map((item) => String(item._id));
const list = (query: Record<string, string | number> = {}) =>
  supertest(app)
    .get("/api/batches")
    .query({ search: prefix, ...query });

beforeAll(async () => {
  await connectDatabase();
  await db.collection("batches").insertMany(fixtures);
});

afterAll(async () => {
  try {
    await db
      .collection("batches")
      .deleteMany({ _id: { $in: fixtures.map((batch) => batch._id) } });
  } finally {
    await mongoClient.close();
  }
});

describe("public batch reads", () => {
  it("paginates open batches by newest date and stable id, including sold-out and expired batches", async () => {
    const expected = [...open].sort(byNewest);
    const first = await list().expect(200);
    expect(first.body).toMatchObject({
      success: true,
      message: "Batches retrieved",
      meta: { page: 1, total: 15, totalPages: 2 },
    });
    expect(ids(first.body.data)).toEqual(ids(expected.slice(0, 9)));
    expect(first.body.data).toHaveLength(9);
    const second = await list({ page: 2 }).expect(200);
    expect(ids(second.body.data)).toEqual(ids(expected.slice(9)));
    expect(
      second.body.data.some(
        (batch: { availableKg: number }) => batch.availableKg === 0,
      ),
    ).toBe(true);
    for (const batch of [...first.body.data, ...second.body.data]) {
      expect(batch).not.toHaveProperty("operatorEmail");
    }
  });

  it("searches title and crop name without regard to case", async () => {
    const crop = await list({ search: `${prefix} mAnGo` }).expect(200);
    expect(crop.body.meta.total).toBe(15);
    const title = await list({
      search: `${prefix.toLowerCase()} bAtCh 11`,
    }).expect(200);
    expect(ids(title.body.data)).toEqual([String(fixtures[11]._id)]);
  });

  it("treats regex metacharacters literally", async () => {
    const result = await list({ search: `${prefix} [literal].*` }).expect(200);
    expect(ids(result.body.data)).toEqual([String(fixtures[1]._id)]);
  });

  it("combines category and district with search", async () => {
    const result = await list({ category: "Fruit", district: "Dhaka" }).expect(
      200,
    );
    expect(result.body.meta.total).toBe(10);
    expect(
      result.body.data.every(
        (batch: { category: string; district: string }) =>
          batch.category === "Fruit" && batch.district === "Dhaka",
      ),
    ).toBe(true);
    const empty = await list({ category: "Fruit", district: "Khulna" }).expect(
      200,
    );
    expect(empty.body.data).toEqual([]);
    expect(empty.body.meta).toEqual({ page: 1, total: 0, totalPages: 0 });
  });

  it.each(["price-asc", "price-desc", "harvest-asc"])(
    "sorts %s across pages with stable ties",
    async (sort) => {
      const expected = [...open].sort((a, b) => {
        const difference =
          sort === "harvest-asc"
            ? a.harvestDate.getTime() - b.harvestDate.getTime()
            : (a.pricePerKg - b.pricePerKg) * (sort === "price-desc" ? -1 : 1);
        return (
          difference || b._id.toHexString().localeCompare(a._id.toHexString())
        );
      });
      const first = await list({ sort }).expect(200);
      const second = await list({ sort, page: 2 }).expect(200);
      expect(ids([...first.body.data, ...second.body.data])).toEqual(
        ids(expected),
      );
    },
  );

  it("returns empty results for missing matches and pages beyond the last", async () => {
    const none = await list({ search: `${prefix}-missing` }).expect(200);
    expect(none.body).toMatchObject({
      data: [],
      meta: { page: 1, total: 0, totalPages: 0 },
    });
    const beyond = await list({ page: 3 }).expect(200);
    expect(beyond.body).toMatchObject({
      data: [],
      meta: { page: 3, total: 15, totalPages: 2 },
    });
  });

  it.each([
    { page: "0" },
    { page: "-1" },
    { page: "1.5" },
    { page: "abc" },
    { page: "1e2" },
    { page: "9007199254740991" },
    { page: "" },
    { category: "Grain" },
    { district: "Unknown" },
    { sort: "newest" },
    { search: ["a", "b"] },
    { page: ["1", "2"] },
    { search: { $ne: "" } },
    { search: "a".repeat(161) },
    { limit: "100" },
  ])("rejects invalid query %j", async (query) => {
    await supertest(app).get("/api/batches").query(query).expect(400);
  });

  it("returns six newest eligible batches, retaining today's Dhaka harvest", async () => {
    const expected = open
      .filter((batch) => batch.availableKg > 0 && batch.harvestDate >= midnight)
      .sort(byNewest)
      .slice(0, 6);
    const result = await supertest(app).get("/api/batches/latest").expect(200);
    expect(ids(result.body.data)).toEqual(ids(expected));
    expect(ids(result.body.data)).toContain(String(fixtures[14]._id));
    for (const batch of result.body.data)
      expect(batch).not.toHaveProperty("operatorEmail");
  });

  it("returns public details, including a closed batch, and validates ids", async () => {
    const result = await supertest(app)
      .get(`/api/batches/${fixtures[12]._id}`)
      .expect(200);
    expect(result.body.data).toMatchObject({
      title: fixtures[12].title,
      status: "dispatched",
    });
    expect(result.body.data).not.toHaveProperty("operatorEmail");
    await supertest(app).get("/api/batches/invalid").expect(400);
    const missing = await supertest(app)
      .get(`/api/batches/${new ObjectId()}`)
      .expect(404);
    expect(missing.body).toEqual({
      success: false,
      message: "Batch not found",
    });
    await supertest(app)
      .get(`/api/batches/${fixtures[0]._id}`)
      .query({ extra: "1" })
      .expect(400);
    await supertest(app)
      .get("/api/batches/latest")
      .query({ page: "1" })
      .expect(400);
  });
});
