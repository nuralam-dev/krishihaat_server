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
  orderStatus: OrderStatus;
  paymentStatus: PaymentStatus;
  outcome: PaymentResultOutcome;
  createdAt: Date;
}

type PaymentSummary = Pick<
  IPayment,
  "tranId" | "status" | "settlementOutcome" | "currency"
>;
type AttemptSummary = Pick<
  ICheckoutAttempt,
  | "tranId"
  | "state"
  | "settlementOutcome"
  | "callbackOutcome"
  | "callbackReason"
>;

function deriveResult(
  order: Pick<IOrder, "status" | "paymentStatus">,
  payments: PaymentSummary[],
  attempt: AttemptSummary | null,
): { outcome: PaymentResultOutcome; tranId: string | null } {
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
    return {
      outcome: "refund_pending",
      tranId:
        refund?.tranId ??
        (attempt?.settlementOutcome === "refund_pending"
          ? attempt.tranId
          : paid?.tranId) ??
        null,
    };
  }
  // Persisted financial state wins over old failed/cancelled checkout attempts.
  if (order.paymentStatus === "paid") {
    return {
      outcome: "settled",
      tranId:
        paid?.tranId ??
        (attempt?.settlementOutcome === "settled" ? attempt.tranId : null),
    };
  }
  if (attempt) {
    if (
      attempt.settlementOutcome === "manual_review" ||
      attempt.callbackReason === "payment_conflict" ||
      attempt.callbackReason === "order_missing"
    ) {
      return { outcome: "manual_review", tranId: attempt.tranId };
    }
    // "review" is also used for transient provider uncertainty and forged
    // callbacks. Only explicit, durable holds above become manual_review.
    if (
      ["initiating", "ready", "uncertain", "rejected", "review"].includes(
        attempt.state,
      ) ||
      attempt.settlementOutcome === "verification_failed" ||
      attempt.settlementOutcome === "verification_mismatch" ||
      attempt.callbackOutcome === "pending"
    ) {
      return { outcome: "pending", tranId: attempt.tranId };
    }
    const current = payments.find(
      (payment) => payment.tranId === attempt.tranId,
    );
    if (
      current?.status === "VALID" &&
      current.settlementOutcome !== "settled"
    ) {
      return { outcome: "manual_review", tranId: attempt.tranId };
    }
    if (
      attempt.state === "cancelled" ||
      attempt.callbackOutcome === "cancelled"
    )
      return { outcome: "cancelled", tranId: attempt.tranId };
    if (attempt.state === "failed" || attempt.callbackOutcome === "failed")
      return { outcome: "failed", tranId: attempt.tranId };
    // A settlement receipt read after a stale unpaid order snapshot must not
    // claim success. A subsequent read will observe the committed paid order.
    return { outcome: "pending", tranId: attempt.tranId };
  }
  if (paid)
    return {
      outcome:
        paid.settlementOutcome === "settled" ? "pending" : "manual_review",
      tranId: paid.tranId,
    };
  if (payments[0]?.status === "CANCELLED")
    return { outcome: "cancelled", tranId: payments[0].tranId };
  if (payments[0]?.status === "FAILED")
    return { outcome: "failed", tranId: payments[0].tranId };
  return {
    outcome:
      order.status === "cancelled"
        ? "cancelled"
        : order.status === "failed"
          ? "failed"
          : "pending",
    tranId: null,
  };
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
    orderStatus: order.status,
    paymentStatus: order.paymentStatus,
    outcome: derived.outcome,
    createdAt: order.createdAt,
  };
}
