import { Batch } from "../batch/batch.model.js";
import { Order } from "../order/order.model.js";
import { Payment } from "../payment/payment.model.js";

interface RevenueSummary {
  total: { revenue: number }[];
  monthly: { month: string; revenue: number }[];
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
    revenue,
    recentOrders,
  ] = await Promise.all([
    Batch.countDocuments(scope),
    Batch.countDocuments({ ...scope, status: "open" }),
    Order.countDocuments(scope),
    Order.countDocuments({ ...scope, status: "pending" }),
    Order.countDocuments({ ...scope, status: "delivered" }),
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
    totalRevenue: summary?.total[0]?.revenue ?? 0,
    monthlyRevenue: months.map((key) => ({
      month: key,
      revenue: monthlyTotals.get(key) ?? 0,
    })),
    recentOrders,
  };
}
