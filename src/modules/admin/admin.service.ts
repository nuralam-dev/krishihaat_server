import type mongoose from "mongoose";

import { db } from "../../config/database.js";
import type { IBatch } from "../batch/batch.interface.js";
import { Batch } from "../batch/batch.model.js";
import type { IPayment } from "../payment/payment.interface.js";
import { Payment } from "../payment/payment.model.js";
import type { AdminBatchesQuery, AdminPaymentsQuery } from "./admin.validation.js";

// Same Asia/Dhaka calendar months as the operator dashboard, with the window
// covering the current month plus the previous five so chart data stays live.
function lastSixMonths(): string[] {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Dhaka",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date());
  const year = Number(parts.find((part) => part.type === "year")!.value);
  const month = Number(parts.find((part) => part.type === "month")!.value);
  return Array.from({ length: 6 }, (_, index) =>
    new Date(Date.UTC(year, month - 5 + index, 1)).toISOString().slice(0, 7),
  );
}

interface RevenueFacet {
  total: { revenue: number }[];
  monthly: { month: string; revenue: number }[];
}

// One order can hold several payment attempts; only the first VALID record
// counts, so a gateway retry never inflates revenue (operator-view rule).
async function validRevenueByMonth(months: string[]): Promise<RevenueFacet> {
  const [summary] = await Payment.aggregate<RevenueFacet>([
    { $match: { status: "VALID" } },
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
  ]);
  return summary ?? { total: [], monthly: [] };
}

export async function getAdminStats() {
  const months = lastSixMonths();
  const users = db.collection("users");

  const [userCounts, totalBatches, revenue] = await Promise.all([
    // One pass over the users collection instead of three countDocuments
    // calls that each scan the same documents.
    users
      .aggregate<{
        totalUsers: number;
        totalOperators: number;
        pendingOperators: number;
      }>([
        {
          $group: {
            _id: null,
            totalUsers: { $sum: 1 },
            totalOperators: {
              $sum: { $cond: [{ $eq: ["$role", "operator"] }, 1, 0] },
            },
            pendingOperators: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      { $eq: ["$role", "operator"] },
                      { $ne: ["$isVerified", true] },
                    ],
                  },
                  1,
                  0,
                ],
              },
            },
          },
        },
        { $project: { _id: 0 } },
      ])
      .toArray(),
    Batch.countDocuments({}),
    validRevenueByMonth(months),
  ]);

  const counts = userCounts[0] ?? {
    totalUsers: 0,
    totalOperators: 0,
    pendingOperators: 0,
  };

  const monthly = new Map(
    revenue.monthly.map((entry) => [entry.month, entry.revenue]),
  );

  return {
    totalUsers: counts.totalUsers,
    totalOperators: counts.totalOperators,
    pendingOperators: counts.pendingOperators,
    totalBatches,
    totalValidRevenue: revenue.total[0]?.revenue ?? 0,
    monthlyRevenue: months.map((month) => ({
      month,
      revenue: monthly.get(month) ?? 0,
    })),
  };
}

const adminBatchProjection = {
  _id: 1,
  title: 1,
  cropName: 1,
  category: 1,
  image: 1,
  district: 1,
  harvestDate: 1,
  totalKg: 1,
  availableKg: 1,
  pricePerKg: 1,
  operatorName: 1,
  operatorEmail: 1,
  farmName: 1,
  status: 1,
  createdAt: 1,
};

export async function listAllBatches(query: AdminBatchesQuery) {
  const filter: mongoose.QueryFilter<IBatch> = {};
  if (query.status) filter.status = query.status;

  const [rows, total] = await Promise.all([
    Batch.find(filter, adminBatchProjection)
      .sort({ createdAt: -1, _id: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean(),
    Batch.countDocuments(filter),
  ]);

  // Sold kg is derived, never stored, so it cannot drift from stock.
  const data = rows.map((row) => ({
    ...row,
    soldKg: row.totalKg - row.availableKg,
  }));

  return {
    data,
    meta: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
    },
  };
}

// No valId, settlement or attempt internals: only what the spec table shows.
const adminPaymentProjection = {
  _id: 0,
  orderId: 1,
  tranId: 1,
  provider: 1,
  cardType: 1,
  buyerEmail: 1,
  operatorEmail: 1,
  cropName: 1,
  amount: 1,
  currency: 1,
  status: 1,
  createdAt: 1,
};

// Global figure regardless of the status filter, so the table header can show
// total valid revenue while the rows show any subset.
async function totalValidRevenue(): Promise<number> {
  const [summary] = await Payment.aggregate<{ revenue: number }>([
    { $match: { status: "VALID" } },
    { $sort: { createdAt: 1, _id: 1 } },
    { $group: { _id: "$orderId", amount: { $first: "$amount" } } },
    { $group: { _id: null, revenue: { $sum: "$amount" } } },
  ]);
  return summary?.revenue ?? 0;
}

export async function listAllPayments(query: AdminPaymentsQuery) {
  const filter: mongoose.QueryFilter<IPayment> = {};
  if (query.status) filter.status = query.status;

  const [data, total, revenue] = await Promise.all([
    Payment.find(filter, adminPaymentProjection)
      .sort({ createdAt: -1, _id: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean(),
    Payment.countDocuments(filter),
    totalValidRevenue(),
  ]);

  return {
    data,
    meta: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
    },
    totalValidRevenue: revenue,
  };
}
