import { Batch } from "../batch/batch.model.js";
import { Order } from "../order/order.model.js";
import { Payment } from "../payment/payment.model.js";

interface RevenueSummary {
  total: { revenue: number }[];
  monthly: { month: string; revenue: number }[];
}

// Orders that are under way or completed.
const ACTIVE_STATUSES = ["confirmed", "dispatched"] as const;
// Purchases count once fulfilled/active and paid: failed, unpaid,
// refund_pending, pending and cancelled orders never add kg or spend.
const PURCHASED_STATUSES = ["confirmed", "dispatched", "delivered"] as const;

interface BuyerSummary {
  totals: { totalOrders: number }[];
  active: { activeOrders: number }[];
  purchased: { totalKgPurchased: number; totalSpent: number }[];
}

function roundBdt(value: number): number {
  // Same nudge the order service uses so x.xx5 ties round up.
  return Math.round((value + Number.EPSILON * Math.max(1, Math.abs(value))) * 100) / 100;
}

const recentOrderProjection = {
  _id: 1,
  batchTitle: 1,
  cropName: 1,
  buyerName: 1,
  buyerEmail: 1,
  quantityKg: 1,
  totalAmount: 1,
  status: 1,
  paymentStatus: 1,
  createdAt: 1,
};

export async function getOperatorDashboard(operatorEmail: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Dhaka",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date());
  const year = Number(parts.find((part) => part.type === "year")!.value);
  const month = Number(parts.find((part) => part.type === "month")!.value);
  // UTC is used only for calendar arithmetic; the current month above and
  // payment month grouping below both use Asia/Dhaka.
  const months = Array.from({ length: 6 }, (_, index) =>
    new Date(Date.UTC(year, month - 6 + index, 1)).toISOString().slice(0, 7),
  );
  const scope = { operatorEmail };

  const [
    totalHarvests,
    activeHarvests,
    totalOrders,
    pendingOrders,
    deliveredOrders,
    kgSold,
    revenue,
    recentOrders,
  ] = await Promise.all([
    Batch.countDocuments(scope),
    Batch.countDocuments({ ...scope, status: "open" }),
    Order.countDocuments(scope),
    Order.countDocuments({ ...scope, status: "pending" }),
    Order.countDocuments({ ...scope, status: "delivered" }),
    // Kg sold reuses the buyer rule: only fulfilled/confirmed paid orders
    // count, so cancelled, refund_pending, failed, pending and unpaid orders
    // never add stock to the operator's total.
    Order.aggregate<{ totalKgSold: number }>([
      {
        $match: {
          ...scope,
          status: { $in: [...PURCHASED_STATUSES] },
          paymentStatus: "paid",
        },
      },
      { $group: { _id: null, totalKgSold: { $sum: "$quantityKg" } } },
    ]),
    Payment.aggregate<RevenueSummary>([
      { $match: { ...scope, status: "VALID" } },
      // Deduplicate before filtering months so a later successful retry
      // cannot count the same order again in a different month.
      { $sort: { createdAt: 1, _id: 1 } },
      {
        $group: {
          _id: "$orderId",
          amount: { $first: "$amount" },
          createdAt: { $first: "$createdAt" },
        },
      },
      {
        $facet: {
          total: [{ $group: { _id: null, revenue: { $sum: "$amount" } } }],
          monthly: [
            {
              $project: {
                amount: 1,
                month: {
                  $dateToString: {
                    date: "$createdAt",
                    format: "%Y-%m",
                    timezone: "Asia/Dhaka",
                  },
                },
              },
            },
            { $match: { month: { $gte: months[0], $lte: months[5] } } },
            { $group: { _id: "$month", revenue: { $sum: "$amount" } } },
            { $project: { _id: 0, month: "$_id", revenue: 1 } },
            { $sort: { month: 1 } },
          ],
        },
      },
    ]),
    Order.find(scope, recentOrderProjection)
      .sort({ createdAt: -1, _id: -1 })
      .limit(5)
      .lean(),
  ]);

  const summary = revenue[0];
  const monthlyTotals = new Map(
    summary?.monthly.map((entry) => [entry.month, entry.revenue]) ?? [],
  );

  return {
    totalHarvests,
    activeHarvests,
    totalOrders,
    pendingOrders,
    deliveredOrders,
    totalKgSold: roundBdt(kgSold[0]?.totalKgSold ?? 0),
    totalRevenue: summary?.total[0]?.revenue ?? 0,
    monthlyRevenue: months.map((key) => ({
      month: key,
      revenue: monthlyTotals.get(key) ?? 0,
    })),
    recentOrders,
  };
}

export async function getBuyerDashboard(buyerEmail: string) {
  // One scoped aggregation pass over the buyerEmail index; $facet keeps the
  // counts, kg and spend consistent within a single read.
  const [summary] = await Order.aggregate<BuyerSummary>([
    { $match: { buyerEmail } },
    {
      $facet: {
        totals: [{ $group: { _id: null, totalOrders: { $sum: 1 } } }],
        active: [
          { $match: { status: { $in: [...ACTIVE_STATUSES] } } },
          { $group: { _id: null, activeOrders: { $sum: 1 } } },
        ],
        purchased: [
          {
            $match: {
              status: { $in: [...PURCHASED_STATUSES] },
              paymentStatus: "paid",
            },
          },
          {
            $group: {
              _id: null,
              totalKgPurchased: { $sum: "$quantityKg" },
              totalSpent: { $sum: "$totalAmount" },
            },
          },
        ],
      },
    },
  ]);

  const totals = summary?.totals[0];
  const active = summary?.active[0];
  const purchased = summary?.purchased[0];

  return {
    totalOrders: totals?.totalOrders ?? 0,
    activeOrders: active?.activeOrders ?? 0,
    totalKgPurchased: roundBdt(purchased?.totalKgPurchased ?? 0),
    totalSpent: roundBdt(purchased?.totalSpent ?? 0),
  };
}
