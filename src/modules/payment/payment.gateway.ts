import { z } from "zod";

import { env } from "../../config/env.js";

const SANDBOX_ORIGIN = "https://sandbox.sslcommerz.com";
const REQUEST_TIMEOUT_MS = 10_000;
const text = z.string().trim().min(1);
// v4 documents a BDT transaction range of 10.00–500000.00.
const moneySchema = z
  .number()
  .min(10)
  .max(500_000)
  .finite()
  .refine((value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-7);
const payloadSchema = z.strictObject({
  tranId: text.max(30),
  amount: moneySchema,
  productName: text.max(255),
  itemCount: z.number().int().positive(),
  customer: z.strictObject({
    name: text.max(50),
    email: z.email().max(50),
    phone: text.max(20),
    address: text.max(50),
    city: text.max(50),
    postcode: text.max(20),
  }),
});

export type InitiatePaymentPayload = z.infer<typeof payloadSchema>;
export { payloadSchema as initiatePaymentPayloadSchema };
export interface InitiatePaymentResult {
  sessionKey: string;
  gatewayUrl: string;
}

export function isTrustedGatewayUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.hash &&
      ["sandbox.sslcommerz.com", "sandbox-gw.sslcommerz.com"].includes(
        url.hostname,
      )
    );
  } catch {
    return false;
  }
}

const initiationResponseSchema = z.object({
  status: z.literal("SUCCESS"),
  sessionkey: text,
  GatewayPageURL: z.string().refine(isTrustedGatewayUrl),
});
const amountSchema = z
  .union([
    z.number(),
    z
      .string()
      .regex(/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/)
      .transform(Number),
  ])
  .pipe(moneySchema);
const validationResponseSchema = z.object({
  status: z.enum(["VALID", "VALIDATED"]),
  val_id: text.max(50),
  tran_id: text.max(30),
  amount: amountSchema,
  currency: z.literal("BDT"),
  bank_tran_id: text,
  card_type: text.optional(),
  risk_level: z
    .union([z.literal("0"), z.literal("1"), z.literal(0), z.literal(1)])
    .transform((value): 0 | 1 => (value === "1" || value === 1 ? 1 : 0)),
});

export interface ValidatePaymentResult {
  status: "VALID" | "VALIDATED";
  valId: string;
  tranId: string;
  amount: number;
  currency: "BDT";
  bankTranId: string;
  cardType?: string;
  riskLevel: 0 | 1;
}

const errorMessages = {
  NOT_CONFIGURED: "Sandbox payment gateway is not configured",
  INVALID_INPUT: "Invalid payment gateway input",
  REQUEST_FAILED: "Payment gateway request failed",
  TIMED_OUT: "Payment gateway request timed out",
  PROVIDER_REJECTED: "Payment gateway rejected the request",
  INVALID_RESPONSE: "Invalid payment gateway response",
} as const;

export class PaymentGatewayError extends Error {
  readonly status: number;

  constructor(readonly code: keyof typeof errorMessages) {
    super(errorMessages[code]);
    this.name = "PaymentGatewayError";
    this.status =
      code === "NOT_CONFIGURED"
        ? 503
        : code === "INVALID_INPUT"
          ? 400
          : code === "TIMED_OUT"
            ? 504
            : 502;
  }
}

function credentials() {
  if (
    env.SSLCOMMERZ_IS_SANDBOX !== "true" ||
    !env.SSLCOMMERZ_STORE_ID ||
    !env.SSLCOMMERZ_STORE_PASSWORD ||
    !env.SSLCOMMERZ_CALLBACK_BASE_URL
  ) {
    throw new PaymentGatewayError("NOT_CONFIGURED");
  }
  return {
    store_id: env.SSLCOMMERZ_STORE_ID,
    store_passwd: env.SSLCOMMERZ_STORE_PASSWORD,
  };
}

export function assertPaymentGatewayConfigured(): void {
  credentials();
}

async function requestJson(url: URL, options: RequestInit): Promise<unknown> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new PaymentGatewayError("TIMED_OUT"));
      controller.abort();
    }, REQUEST_TIMEOUT_MS);
  });
  try {
    return await Promise.race([
      (async () => {
        const response = await fetch(url, {
          ...options,
          signal: controller.signal,
          redirect: "error",
          cache: "no-store",
          headers: { Accept: "application/json" },
        });
        if (!response.ok) throw new PaymentGatewayError("REQUEST_FAILED");
        try {
          return (await response.json()) as unknown;
        } catch {
          throw new PaymentGatewayError("INVALID_RESPONSE");
        }
      })(),
      timeout,
    ]);
  } catch (error) {
    // Never retain fetch errors, request URLs, response bodies or causes:
    // validation URLs contain the store password per the provider protocol.
    if (error instanceof PaymentGatewayError) throw error;
    throw new PaymentGatewayError("REQUEST_FAILED");
  } finally {
    clearTimeout(timer);
  }
}

/** Server-only. BDT, Bangladesh delivery; callback routes are wired separately. */
export async function initiatePayment(
  payload: InitiatePaymentPayload,
): Promise<InitiatePaymentResult> {
  const auth = credentials();
  const parsed = payloadSchema.safeParse(payload);
  if (!parsed.success) throw new PaymentGatewayError("INVALID_INPUT");
  const input = parsed.data;
  const callback = (name: string) =>
    `${env.SSLCOMMERZ_CALLBACK_BASE_URL.replace(/\/+$/, "")}/api/payments/${name}`;
  const body = new URLSearchParams({
    ...auth,
    total_amount: input.amount.toFixed(2),
    currency: "BDT",
    tran_id: input.tranId,
    success_url: callback("success"),
    fail_url: callback("fail"),
    cancel_url: callback("cancel"),
    ipn_url: callback("ipn"),
    cus_name: input.customer.name,
    cus_email: input.customer.email,
    cus_phone: input.customer.phone,
    cus_add1: input.customer.address,
    cus_city: input.customer.city,
    cus_postcode: input.customer.postcode,
    cus_country: "Bangladesh",
    shipping_method: "YES",
    ship_name: input.customer.name,
    ship_add1: input.customer.address,
    ship_city: input.customer.city,
    ship_postcode: input.customer.postcode,
    ship_country: "Bangladesh",
    num_of_item: String(input.itemCount),
    product_name: input.productName,
    product_category: "Agriculture",
    product_profile: "general",
  });
  const raw = await requestJson(
    new URL("/gwprocess/v4/api.php", SANDBOX_ORIGIN),
    {
      method: "POST",
      body,
    },
  );
  if (z.object({ status: z.literal("FAILED") }).safeParse(raw).success) {
    throw new PaymentGatewayError("PROVIDER_REJECTED");
  }
  const response = initiationResponseSchema.safeParse(raw);
  if (!response.success) throw new PaymentGatewayError("INVALID_RESPONSE");
  return {
    sessionKey: response.data.sessionkey,
    gatewayUrl: response.data.GatewayPageURL,
  };
}

/** Does not settle an order. Callers must match transaction, amount and risk. */
export async function validatePayment(
  valId: string,
): Promise<ValidatePaymentResult> {
  const auth = credentials();
  const input = text.max(50).safeParse(valId);
  if (!input.success) throw new PaymentGatewayError("INVALID_INPUT");
  const url = new URL("/validator/api/validationserverAPI.php", SANDBOX_ORIGIN);
  url.search = new URLSearchParams({
    ...auth,
    val_id: input.data,
    format: "json",
  }).toString();
  const raw = await requestJson(url, { method: "GET" });
  if (
    z
      .object({
        status: z.enum(["INVALID_TRANSACTION", "FAILED", "CANCELLED"]),
      })
      .safeParse(raw).success
  ) {
    throw new PaymentGatewayError("PROVIDER_REJECTED");
  }
  const response = validationResponseSchema.safeParse(raw);
  if (!response.success || response.data.val_id !== input.data) {
    throw new PaymentGatewayError("INVALID_RESPONSE");
  }
  const data = response.data;
  return {
    status: data.status,
    valId: data.val_id,
    tranId: data.tran_id,
    amount: data.amount,
    currency: data.currency,
    bankTranId: data.bank_tran_id,
    cardType: data.card_type,
    riskLevel: data.risk_level,
  };
}

const queryEntrySchema = z
  .object({
    tran_id: text.max(30),
    status: z.enum(["VALID", "VALIDATED", "FAILED", "CANCELLED", "PENDING"]),
    val_id: z.string().trim().max(50).optional(),
    amount: amountSchema,
    currency: text.optional(),
    currency_type: text.optional(),
    currency_amount: amountSchema.optional(),
  })
  .refine((entry) => Boolean(entry.currency_type || entry.currency));
const transactionQuerySchema = z
  .object({
    APIConnect: z.literal("DONE"),
    no_of_trans_found: z
      .union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
      .pipe(z.number().int().min(0).max(100)),
    element: z.array(queryEntrySchema).max(100),
  })
  .refine((response) => response.no_of_trans_found === response.element.length);

export interface QueriedTransaction {
  tranId: string;
  status: "VALID" | "VALIDATED" | "FAILED" | "CANCELLED" | "PENDING";
  valId?: string;
  amount: number;
  currency: string;
}

/** Official merchant transaction query, sandbox only; never use callback status as evidence. */
export async function queryTransaction(
  tranId: string,
): Promise<QueriedTransaction[]> {
  const auth = credentials();
  const input = text.max(30).safeParse(tranId);
  if (!input.success) throw new PaymentGatewayError("INVALID_INPUT");
  const url = new URL(
    "/validator/api/merchantTransIDvalidationAPI.php",
    SANDBOX_ORIGIN,
  );
  url.search = new URLSearchParams({
    ...auth,
    tran_id: input.data,
    format: "json",
  }).toString();
  const response = transactionQuerySchema.safeParse(
    await requestJson(url, { method: "GET" }),
  );
  if (
    !response.success ||
    response.data.element.some((entry) => entry.tran_id !== input.data)
  ) {
    throw new PaymentGatewayError("INVALID_RESPONSE");
  }
  return response.data.element.map((entry) => ({
    tranId: entry.tran_id,
    status: entry.status,
    valId: entry.val_id || undefined,
    amount: entry.currency_amount ?? entry.amount,
    currency: entry.currency_type ?? entry.currency!,
  }));
}
