import { z } from "zod";

// Mirrors the category list in crop.model.ts.
const categories = [
  "Fruit",
  "Vegetable",
  "Rice & Grain",
  "Fish",
  "Honey & Dairy",
  "Spice",
] as const;

const cropId = z.string().regex(/^[0-9a-f]{24}$/, "Invalid crop id");

const name = z.string().trim().min(1, "Name is required").max(120);
const image = z.string().trim().min(1, "Image is required");
const season = z.string().trim().min(1, "Season is required");
const description = z.string().trim().min(1, "Description is required");

export const idParamsSchema = z.object({
  params: z.object({ id: cropId }),
});

export const createCropSchema = z.object({
  body: z.object({
    name,
    category: z.enum(categories),
    image,
    season,
    description,
    isActive: z.boolean().optional(),
  }),
});

export const updateCropSchema = z.object({
  params: z.object({ id: cropId }),
  body: z
    .object({
      name: name.optional(),
      category: z.enum(categories).optional(),
      image: image.optional(),
      season: season.optional(),
      description: description.optional(),
      isActive: z.boolean().optional(),
    })
    .refine((value) => Object.keys(value).length > 0, {
      message: "At least one field is required",
    }),
});

export type IdParams = z.infer<typeof idParamsSchema>["params"];
export type CreateCropBody = z.infer<typeof createCropSchema>["body"];
export type UpdateCropBody = z.infer<typeof updateCropSchema>["body"];
