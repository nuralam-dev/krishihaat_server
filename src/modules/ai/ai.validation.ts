import { z } from "zod";

export const harvestAssistantSchema = z.object({
  body: z.strictObject({ message: z.string().trim().min(1).max(500) }),
});

export type HarvestAssistantBody = z.infer<typeof harvestAssistantSchema>["body"];

export const assistantSelectionSchema = z.strictObject({
  language: z.enum(["en", "bn"]),
  intent: z.enum(["recommend", "clarify", "off_topic", "no_match"]),
  batchIds: z.array(z.string().regex(/^[0-9a-f]{24}$/)).max(5),
});
