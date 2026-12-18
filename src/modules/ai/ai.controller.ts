import type { Request, Response } from "express";

import { AssistantError, harvestAssistant } from "./ai.service.js";
import type { HarvestAssistantBody } from "./ai.validation.js";

export async function harvestAssistantController(_req: Request, res: Response): Promise<void> {
  const { body } = res.locals.validated as { body: HarvestAssistantBody };
  try {
    const data = await harvestAssistant(body.message);
    res.status(200).json({ success: true, data });
  } catch (error) {
    if (!(error instanceof AssistantError)) throw error;
    res.status(error.status).json({ success: false, message: error.message });
  }
}
