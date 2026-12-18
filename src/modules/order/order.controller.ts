import type { Request, Response } from "express";

import * as orderService from "./order.service.js";
import type { CreateOrderBody, MyOrdersQuery, OperatorOrdersQuery } from "./order.validation.js";

export async function createOrder(req: Request, res: Response): Promise<void> {
  const userId = req.user?.id;
  if (!userId) {
    res
      .status(401)
      .json({ success: false, message: "Authentication required" });
    return;
  }
  const { body } = res.locals.validated as { body: CreateOrderBody };
  const order = await orderService.createOrder(userId, body);
  res
    .status(201)
    .json({ success: true, message: "Order created", data: order });
}

export async function operatorOrders(req: Request, res: Response): Promise<void> {
  const email = req.user?.email;
  if (!email) {
    res.status(401).json({ success: false, message: "Authentication required" });
    return;
  }
  const { query } = res.locals.validated as { query: OperatorOrdersQuery };
  const result = await orderService.listOperatorOrders(email, query);
  res.status(200).json({ success: true, ...result });
}

export async function myOrders(req: Request, res: Response): Promise<void> {
  const email = req.user?.email;
  if (!email) {
    res.status(401).json({ success: false, message: "Authentication required" });
    return;
  }
  const { query } = res.locals.validated as { query: MyOrdersQuery };
  const result = await orderService.listMyOrders(email, query);
  res.status(200).json({ success: true, ...result });
}
