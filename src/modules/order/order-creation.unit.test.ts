import mongoose from "mongoose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../config/env.js", () => ({
  env: {
    SSLCOMMERZ_CHECKOUT_ENABLED: true,
    SSLCOMMERZ_STORE_ID: "test-store",
    SSLCOMMERZ_STORE_PASSWORD: "test-password",
    SSLCOMMERZ_IS_SANDBOX: "true",
    SSLCOMMERZ_CALLBACK_BASE_URL: "https://api.example.com",
  },
}));
vi.mock("../user/user.service.js", () => ({ getProfile: vi.fn() }));
vi.mock("../payment/payment.gateway.js", async (original) => ({
  ...(await original<typeof import("../payment/payment.gateway.js")>()),
  assertPaymentGatewayConfigured: vi.fn(),
  initiatePayment: vi.fn(),
}));

import { Batch } from "../batch/batch.model.js";
import * as userService from "../user/user.service.js";
import { CheckoutAttempt } from "../payment/checkout-attempt.model.js";
import { initiatePayment } from "../payment/payment.gateway.js";
import { initOrderPayment } from "../payment/payment-init.service.js";
import { Order } from "./order.model.js";
import { createOrder } from "./order.service.js";
import { createOrderSchema } from "./order.validation.js";
import { env } from "../../config/env.js";

const batchId = new mongoose.Types.ObjectId();
const orderId = new mongoose.Types.ObjectId();
const requestBody = {
  batchId: String(batchId),
  quantityKg: 5,
  buyerPhone: "01712345678",
  deliveryAddress: "House 1, Road 2",
  deliveryDistrict: "Dhaka",
  deliveryPostcode: "1200",
};
let storedOrder: Record<string, unknown>;
let batch: Record<string, unknown>;
const endSession = vi.fn();

beforeEach(() => {
  batch = {
    _id: batchId,
    title: "Mango batch",
    cropName: "Mango",
    image: "https://example.com/mango.png",
    harvestDate: new Date(Date.now() + 86_400_000),
    status: "open",
    minOrderKg: 5,
    availableKg: 20,
    pricePerKg: 12.345,
    deliveryCharge: 7.89,
    operatorEmail: "farm@example.com",
    farmName: "Stored Farm",
  };
  storedOrder = {
    _id: orderId,
    batchId,
    batchTitle: "Mango batch",
    totalAmount: 69.62,
    quantityKg: 5,
    status: "pending",
    paymentStatus: "unpaid",
    buyerName: "Stored Buyer",
    buyerEmail: "buyer@example.com",
    buyerPhone: requestBody.buyerPhone,
    deliveryAddress: requestBody.deliveryAddress,
    deliveryDistrict: "Dhaka",
    deliveryPostcode: "0123",
    operatorEmail: "farm@example.com",
    cropName: "Mango",
  };
  vi.mocked(userService.getProfile)
    .mockReset()
    .mockResolvedValue({
      name: "Stored Buyer",
      email: "buyer@example.com",
      role: "user",
    } as never);
  endSession.mockReset().mockResolvedValue(undefined);
  vi.spyOn(mongoose, "startSession").mockResolvedValue({
    withTransaction: async (work: () => Promise<unknown>) => work(),
    endSession,
  } as never);
  vi.spyOn(Batch, "findById").mockImplementation((() => ({
    session() {
      return this;
    },
    lean: async () => batch,
  })) as never);
  vi.spyOn(Batch, "updateOne").mockResolvedValue({ matchedCount: 1 } as never);
  vi.spyOn(Order, "create").mockImplementation((async (
    rows: Record<string, unknown>[],
  ) => [new Order(rows[0])]) as never);
  vi.spyOn(Order, "findOne").mockImplementation((() => ({
    lean: async () => storedOrder,
  })) as never);
  vi.spyOn(CheckoutAttempt, "findOneAndUpdate").mockResolvedValue(null);
  vi.spyOn(CheckoutAttempt, "create").mockResolvedValue({} as never);
  vi.spyOn(CheckoutAttempt, "updateOne").mockResolvedValue({
    matchedCount: 1,
  } as never);
  vi.mocked(initiatePayment).mockReset().mockResolvedValue({
    sessionKey: "test-session",
    gatewayUrl: "https://sandbox.sslcommerz.com/EasyCheckOut/test-session",
  });
});
afterEach(() => vi.restoreAllMocks());

describe("new order delivery postcode", () => {
  it("keeps order creation available when checkout is disabled", async () => {
    const enabled = env.SSLCOMMERZ_CHECKOUT_ENABLED;
    env.SSLCOMMERZ_CHECKOUT_ENABLED = false;
    try {
      const { body } = createOrderSchema.parse({ body: requestBody });
      expect(await createOrder("buyer-id", body)).toMatchObject({
        status: "pending",
        paymentStatus: "unpaid",
        deliveryPostcode: "1200",
      });
      expect(initiatePayment).not.toHaveBeenCalled();
    } finally {
      env.SSLCOMMERZ_CHECKOUT_ENABLED = enabled;
    }
  });
  it.each(["1200", "0123", "0000", " 0123 "])(
    "accepts and preserves string postcode %j",
    (deliveryPostcode) => {
      const parsed = createOrderSchema.parse({
        body: { ...requestBody, deliveryPostcode },
      });
      expect(parsed.body.deliveryPostcode).toBe(deliveryPostcode.trim());
      expect(typeof parsed.body.deliveryPostcode).toBe("string");
    },
  );

  it.each([
    undefined,
    null,
    1234,
    "",
    "   ",
    "123",
    "12345",
    "12a4",
    "12 34",
    "+123",
    "১২৩৪",
    ["1234"],
    {},
  ])("rejects invalid or omitted postcode %j", (deliveryPostcode) => {
    const parsed = createOrderSchema.safeParse({
      body: { ...requestBody, deliveryPostcode },
    });
    expect(parsed.success).toBe(false);
    if (!parsed.success)
      expect(parsed.error.issues[0].path).toEqual(["body", "deliveryPostcode"]);
  });

  it("stores trimmed postcode with identity and prices derived from the database", async () => {
    const { body } = createOrderSchema.parse({
      body: { ...requestBody, deliveryPostcode: " 0123 " },
    });
    const created = await createOrder("buyer-id", body);
    expect(created).toMatchObject({
      deliveryPostcode: "0123",
      buyerName: "Stored Buyer",
      buyerEmail: "buyer@example.com",
      pricePerKg: 12.345,
      deliveryCharge: 7.89,
      totalAmount: 69.62,
      status: "pending",
      paymentStatus: "unpaid",
    });
    expect(Batch.updateOne).toHaveBeenCalledWith(
      { _id: batchId, status: "open" },
      { $inc: { __v: 1 } },
      expect.objectContaining({ session: expect.anything() }),
    );
    expect(batch.availableKg).toBe(20);
    expect(endSession).toHaveBeenCalledOnce();
  });

  it.each([
    "buyerEmail",
    "buyerName",
    "totalAmount",
    "pricePerKg",
    "status",
    "paymentStatus",
  ])("continues rejecting client-controlled %s", (field) => {
    expect(
      createOrderSchema.safeParse({
        body: { ...requestBody, [field]: "forged" },
      }).success,
    ).toBe(false);
  });

  it("preserves the service buyer-role guard", async () => {
    vi.mocked(userService.getProfile).mockResolvedValueOnce({
      role: "operator",
      name: "Operator",
      email: "operator@example.com",
    } as never);
    const { body } = createOrderSchema.parse({ body: requestBody });
    await expect(createOrder("operator-id", body)).rejects.toMatchObject({
      status: 403,
    });
    expect(Order.create).not.toHaveBeenCalled();
    expect(mongoose.startSession).not.toHaveBeenCalled();
  });

  it("preserves stock checks when a postcode is supplied", async () => {
    batch.availableKg = 4;
    const { body } = createOrderSchema.parse({ body: requestBody });
    await expect(createOrder("buyer-id", body)).rejects.toMatchObject({
      status: 409,
    });
    expect(Order.create).not.toHaveBeenCalled();
    expect(Batch.updateOne).not.toHaveBeenCalled();
  });

  it("allows legacy documents without a postcode, without adding a default", async () => {
    const legacy = new Order({});
    await expect(
      legacy.validate(["deliveryPostcode"]),
    ).resolves.toBeUndefined();
    expect(legacy.toObject()).not.toHaveProperty("deliveryPostcode");
  });

  it("also enforces the provided postcode format at the model boundary", async () => {
    const invalid = new Order({ deliveryPostcode: "12a4" });
    await expect(invalid.validate(["deliveryPostcode"])).rejects.toMatchObject({
      errors: { deliveryPostcode: expect.anything() },
    });
    const valid = new Order({ deliveryPostcode: " 0123 " });
    await expect(valid.validate(["deliveryPostcode"])).resolves.toBeUndefined();
    expect(valid.deliveryPostcode).toBe("0123");
  });
});

describe("stored postcode at checkout", () => {
  it.each([undefined, "", "123", "12345", "12a4", 1234])(
    "blocks legacy or invalid postcode %j with a specific message",
    async (deliveryPostcode) => {
      storedOrder.deliveryPostcode = deliveryPostcode;
      await expect(
        initOrderPayment("buyer@example.com", String(orderId)),
      ).rejects.toMatchObject({
        status: 400,
        message:
          "A stored delivery postcode containing exactly 4 digits is required for checkout",
      });
      expect(initiatePayment).not.toHaveBeenCalled();
      expect(CheckoutAttempt.create).not.toHaveBeenCalled();
    },
  );

  it("passes the stored leading-zero postcode to the gateway", async () => {
    await initOrderPayment("buyer@example.com", String(orderId));
    expect(initiatePayment).toHaveBeenCalledWith(
      expect.objectContaining({
        customer: expect.objectContaining({ postcode: "0123" }),
      }),
    );
    expect(Order.create).not.toHaveBeenCalled();
    expect(Batch.updateOne).not.toHaveBeenCalled();
  });

  it("defaults checkout to disabled when configuration is omitted", async () => {
    const actual = await vi.importActual<
      typeof import("../payment/payment.config.js")
    >("../payment/payment.config.js");
    expect(
      actual.sslCommerzConfigSchema.parse({}).SSLCOMMERZ_CHECKOUT_ENABLED,
    ).toBe(false);
  });
});
