import { z } from "zod";
import { ITEM_CATEGORIES } from "./types";

export const createItemSchema = z.object({
  title: z
    .string({ error: "Title must be a string." })
    .trim()
    .min(1, "Title cannot be empty.")
    .max(160, "Title must be 160 characters or fewer."),
  category: z.enum(ITEM_CATEGORIES).optional().default("general"),
});

export const updateItemSchema = z
  .object({
    title: z
      .string({ error: "Title must be a string." })
      .trim()
      .min(1, "Title cannot be empty.")
      .max(160, "Title must be 160 characters or fewer.")
      .optional(),
    category: z.enum(ITEM_CATEGORIES).optional(),
    completed: z.boolean().optional(),
  })
  .refine(
    (data) =>
      data.title !== undefined ||
      data.category !== undefined ||
      data.completed !== undefined,
    { message: "Provide at least one field to update." }
  );

export function parsePositiveIntId(rawId: string): number | null {
  if (!/^\d+$/.test(rawId)) {
    return null;
  }
  const parsed = Number(rawId);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    return null;
  }
  return parsed;
}
