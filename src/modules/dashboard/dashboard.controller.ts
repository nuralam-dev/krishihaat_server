import type { Request, Response } from "express";

import * as dashboardService from "./dashboard.service.js";

export async function operatorDashboard(req: Request, res: Response): Promise<void> {
  const email = req.user?.email;
  if (!email) {
    res.status(401).json({ success: false, message: "Authentication required" });
    return;
  }

  const data = await dashboardService.getOperatorDashboard(email);
  res.status(200).json({ success: true, data });
}

export async function buyerDashboard(req: Request, res: Response): Promise<void> {
  const email = req.user?.email;
  if (!email) {
    res.status(401).json({ success: false, message: "Authentication required" });
    return;
  }

  const data = await dashboardService.getBuyerDashboard(email);
  res.status(200).json({ success: true, data });
}
