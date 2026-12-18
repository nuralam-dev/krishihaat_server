import type mongoose from "mongoose";

import type { IPayment } from "./payment.interface.js";
import { Payment } from "./payment.model.js";
import type { MyPaymentsQuery, OperatorPaymentsQuery } from "./payment.validation.js";

const operatorPaymentProjection = {
  _id: 0,
  orderId: 1,
  tranId: 1,
  cropName: 1,
  buyerEmail: 1,
  amount: 1,
  currency: 1,
  status: 1,
  createdAt: 1,
};

export async function listOperatorPayments(
  operatorEmail: string,
  query: OperatorPaymentsQuery,
) {
  const filter: mongoose.QueryFilter<IPayment> = { operatorEmail };
  if (query.status) filter.status = query.status;

  const [data, total] = await Promise.all([
    Payment.find(filter, operatorPaymentProjection)
      .sort({ createdAt: -1, _id: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean(),
    Payment.countDocuments(filter),
  ]);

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

const buyerPaymentProjection = {
  _id: 0,
  orderId: 1,
  batchId: 1,
  tranId: 1,
  cropName: 1,
  amount: 1,
  currency: 1,
  cardType: 1,
  status: 1,
  createdAt: 1,
};

export async function listBuyerPayments(
  buyerEmail: string,
  query: MyPaymentsQuery,
) {
  const filter: mongoose.QueryFilter<IPayment> = { buyerEmail };
  if (query.status) filter.status = query.status;

  const [data, total] = await Promise.all([
    Payment.find(filter, buyerPaymentProjection)
      .sort({ createdAt: -1, _id: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean(),
    Payment.countDocuments(filter),
  ]);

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
