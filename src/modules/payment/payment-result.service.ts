import type {
  IOrder,
  OrderStatus,
  PaymentStatus,
} from "../order/order.interface.js";
import { Order } from "../order/order.model.js";
import { CheckoutAttempt } from "./checkout-attempt.model.js";
import type { ICheckoutAttempt } from "./checkout-attempt.model.js";
import type { IPayment } from "./payment.interface.js";
import { Payment } from "./payment.model.js";

export type PaymentResultOutcome =
  | "settled"
  | "failed"
  | "cancelled"
  | "pending"
  | "refund_pending"
  | "manual_review";
export interface PaymentResultData {
  orderId: string;
  batchId: string;
  batchTitle: string;
  cropName: string;
  image: string;
  quantityKg: number;
  totalAmount: number;
  currency: "BDT";
  tranId: string | null;
  provider: "stripe" | "sslcommerz" | null;
  orderStatus: OrderStatus;
  paymentStatus: PaymentStatus;
  outcome: PaymentResultOutcome;
  createdAt: Date;
}

type PaymentSummary = Pick<
  IPayment,
  "tranId" | "status" | "settlementOutcome" | "currency" | "provider"
>;
type AttemptSummary = Pick<
  ICheckoutAttempt,
  | "tranId"
  | "provider"
  | "paymentIntentId"
  | "state"
  | "settlementOutcome"
  | "callbackOutcome"
  | "callbackReason"
>;

// Legacy records predate the provider field. Stripe attempt tranId is an
// internal attempt UUID; only paymentIntentId is a public payment transaction.
function evidence(
  source?: PaymentSummary | AttemptSummary | null,
): Pick<PaymentResultData, "tranId" | "provider"> {
  if (!source) return { tranId: null, provider: null };
  const provider = source.provider ?? "sslcommerz";
  return {
    provider,
    tranId:
      provider === "stripe" && "state" in source
        ? (source.paymentIntentId ?? null)
        : source.tranId,
  };
}

function deriveResult(
  order: Pick<IOrder, "status" | "paymentStatus">,
  payments: PaymentSummary[],
  attempt: AttemptSummary | null,
): Pick<PaymentResultData, "outcome" | "tranId" | "provider"> {
  const from = (
    outcome: PaymentResultOutcome,
    source?: PaymentSummary | AttemptSummary | null,
  ) => ({ outcome, ...evidence(source) });
  const valid = payments.filter(
    (payment) => payment.status === "VALID" && payment.currency === "BDT",
  );
  const paid =
    valid.find((payment) => payment.settlementOutcome === "settled") ??
    valid[0];
  const refund = valid.find(
    (payment) => payment.settlementOutcome === "refund_pending",
  );
  if (
    order.paymentStatus === "refund_pending" ||
    refund ||
    attempt?.settlementOutcome === "refund_pending"
  ) {
    return from(
      "refund_pending",
      refund ??
        (attempt?.settlementOutcome === "refund_pending" ? attempt : paid),
    );
  }
  // Explicit financial holds can represent a second payment on an already paid
  // order. Keep those visible while ignoring old failed checkout attempts.
  if (
    attempt?.settlementOutcome === "manual_review" ||
    attempt?.callbackReason === "payment_conflict" ||
    attempt?.callbackReason === "order_missing"
  )
    return from("manual_review", attempt);
  if (order.paymentStatus === "paid")
    return from(
      "settled",
      paid ?? (attempt?.settlementOutcome === "settled" ? attempt : null),
    );

  if (attempt) {
    // A ready session or return URL never proves that money was settled.
    if (
      ["initiating", "ready", "uncertain", "rejected", "review"].includes(
        attempt.state,
      ) ||
      attempt.settlementOutcome === "verification_failed" ||
      attempt.settlementOutcome === "verification_mismatch" ||
      attempt.callbackOutcome === "pending"
    )
      return from("pending", attempt);
    const current = payments.find(
      (payment) =>
        payment.tranId === evidence(attempt).tranId &&
        (payment.provider ?? "sslcommerz") ===
          (attempt.provider ?? "sslcommerz"),
    );
    if (current?.status === "VALID" && current.settlementOutcome !== "settled")
      return from("manual_review", attempt);
    if (
      attempt.state === "cancelled" ||
      attempt.callbackOutcome === "cancelled"
    )
      return from("cancelled", attempt);
    if (attempt.state === "failed" || attempt.callbackOutcome === "failed")
      return from("failed", attempt);
    // Avoid claiming success from a receipt read after a stale unpaid order.
    return from("pending", attempt);
  }
  if (paid)
    return from(
      paid.settlementOutcome === "settled" ? "pending" : "manual_review",
      paid,
    );
  if (payments[0]?.status === "CANCELLED")
    return from("cancelled", payments[0]);
  if (payments[0]?.status === "FAILED") return from("failed", payments[0]);
  return from(
    order.status === "cancelled"
      ? "cancelled"
      : order.status === "failed"
        ? "failed"
        : "pending",
  );
}

export async function getPaymentResult(
  buyerEmail: string,
  orderId: string,
): Promise<PaymentResultData> {
  if (!buyerEmail)
    throw Object.assign(new Error("Authentication required"), { status: 401 });
  if (!/^[a-f0-9]{24}$/i.test(orderId))
    throw Object.assign(new Error("Invalid order id"), { status: 400 });
  const order = await Order.findOne(
    { _id: orderId, buyerEmail },
    {
      _id: 1,
      batchId: 1,
      batchTitle: 1,
      cropName: 1,
      image: 1,
      quantityKg: 1,
      totalAmount: 1,
      status: 1,
      paymentStatus: 1,
      createdAt: 1,
    },
  ).lean();
  if (!order)
    throw Object.assign(new Error("Order not found"), { status: 404 });

  const [payments, attempt] = await Promise.all([
    Payment.find(
      { orderId: order._id, buyerEmail },
      {
        _id: 0,
        tranId: 1,
        provider: 1,
        status: 1,
        currency: 1,
        settlementOutcome: 1,
      },
    )
      .sort({ createdAt: -1, _id: -1 })
      .lean(),
    CheckoutAttempt.findOne(
      { _id: order._id, buyerEmail },
      {
        _id: 0,
        tranId: 1,
        provider: 1,
        paymentIntentId: 1,
        state: 1,
        settlementOutcome: 1,
        callbackOutcome: 1,
        callbackReason: 1,
      },
    ).lean(),
  ]);
  const derived = deriveResult(order, payments, attempt);
  return {
    orderId: String(order._id),
    batchId: String(order.batchId),
    batchTitle: order.batchTitle,
    cropName: order.cropName,
    image: order.image,
    quantityKg: order.quantityKg,
    totalAmount: order.totalAmount,
    currency: "BDT",
    tranId: derived.tranId,
    provider: derived.provider,
    orderStatus: order.status,
    paymentStatus: order.paymentStatus,
    outcome: derived.outcome,
    createdAt: order.createdAt,
  };
}
