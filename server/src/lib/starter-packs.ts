import { eq } from "drizzle-orm";
import type { AppDatabase } from "../db";
import { ingredientCategories, ingredients } from "../db/schema/stock";
import { normalizeIngredientNameKey } from "./ingredient-name";

type Tx = Parameters<Parameters<AppDatabase["transaction"]>[0]>[0];

export type StarterPackUnit = "grams" | "ml" | "pcs" | "kg" | "litre";

export type StarterPackLine = {
  displayName: string;
  unit: StarterPackUnit;
  /** Must match a seeded `ingredient_categories.name` (case-insensitive). */
  categoryName: string;
};

const PACK_UNIVERSAL: StarterPackLine[] = [
  { displayName: "Salt", unit: "grams", categoryName: "Universal" },
  { displayName: "Sugar", unit: "grams", categoryName: "Universal" },
  { displayName: "Refined oil", unit: "ml", categoryName: "Universal" },
  { displayName: "Water", unit: "ml", categoryName: "Universal" },
  { displayName: "Maida", unit: "grams", categoryName: "Dry & grocery" },
  { displayName: "Wheat flour", unit: "grams", categoryName: "Dry & grocery" },
  { displayName: "Rice", unit: "grams", categoryName: "Dry & grocery" },
];

const PACK_VEG_BASE: StarterPackLine[] = [
  { displayName: "Onion", unit: "grams", categoryName: "Produce" },
  { displayName: "Tomato", unit: "grams", categoryName: "Produce" },
  { displayName: "Potato", unit: "grams", categoryName: "Produce" },
  { displayName: "Capsicum", unit: "grams", categoryName: "Produce" },
  { displayName: "Carrot", unit: "grams", categoryName: "Produce" },
  { displayName: "Beans", unit: "grams", categoryName: "Produce" },
  { displayName: "Green peas", unit: "grams", categoryName: "Produce" },
  { displayName: "Garlic", unit: "grams", categoryName: "Produce" },
  { displayName: "Ginger", unit: "grams", categoryName: "Produce" },
  { displayName: "Spinach", unit: "grams", categoryName: "Produce" },
  { displayName: "Cabbage", unit: "grams", categoryName: "Produce" },
];

const PACK_DAIRY: StarterPackLine[] = [
  { displayName: "Paneer", unit: "grams", categoryName: "Dairy" },
  { displayName: "Milk", unit: "ml", categoryName: "Dairy" },
  { displayName: "Butter", unit: "grams", categoryName: "Dairy" },
  { displayName: "Cheese", unit: "grams", categoryName: "Dairy" },
  { displayName: "Cream", unit: "ml", categoryName: "Dairy" },
  { displayName: "Curd", unit: "grams", categoryName: "Dairy" },
];

const PACK_NON_VEG: StarterPackLine[] = [
  { displayName: "Chicken", unit: "grams", categoryName: "Protein" },
  { displayName: "Mutton", unit: "grams", categoryName: "Protein" },
  { displayName: "Fish", unit: "grams", categoryName: "Protein" },
  { displayName: "Eggs", unit: "pcs", categoryName: "Protein" },
  { displayName: "Prawns", unit: "grams", categoryName: "Protein" },
];

const CUISINE: Record<string, StarterPackLine[]> = {
  indian: [
    { displayName: "Turmeric powder", unit: "grams", categoryName: "Spices" },
    { displayName: "Red chilli powder", unit: "grams", categoryName: "Spices" },
    { displayName: "Coriander powder", unit: "grams", categoryName: "Spices" },
    { displayName: "Cumin powder", unit: "grams", categoryName: "Spices" },
    { displayName: "Garam masala", unit: "grams", categoryName: "Spices" },
    { displayName: "Kasuri methi", unit: "grams", categoryName: "Spices" },
    { displayName: "Mustard oil", unit: "ml", categoryName: "Sauces & condiments" },
  ],
  chinese: [
    { displayName: "Soy sauce", unit: "ml", categoryName: "Sauces & condiments" },
    { displayName: "Vinegar", unit: "ml", categoryName: "Sauces & condiments" },
    { displayName: "Chilli sauce", unit: "ml", categoryName: "Sauces & condiments" },
    { displayName: "Spring onion", unit: "grams", categoryName: "Produce" },
  ],
  italian: [
    { displayName: "Olive oil", unit: "ml", categoryName: "Sauces & condiments" },
    { displayName: "Oregano", unit: "grams", categoryName: "Spices" },
    { displayName: "Basil", unit: "grams", categoryName: "Spices" },
    { displayName: "Tomato sauce", unit: "ml", categoryName: "Sauces & condiments" },
    { displayName: "Pasta", unit: "grams", categoryName: "Dry & grocery" },
  ],
  mexican: [
    { displayName: "Kidney beans", unit: "grams", categoryName: "Dry & grocery" },
    { displayName: "Sweet corn", unit: "grams", categoryName: "Produce" },
    { displayName: "Tortilla flour", unit: "grams", categoryName: "Dry & grocery" },
    { displayName: "Salsa base", unit: "ml", categoryName: "Sauces & condiments" },
  ],
  continental: [
    { displayName: "Black pepper", unit: "grams", categoryName: "Spices" },
    { displayName: "Butter", unit: "grams", categoryName: "Dairy" },
    { displayName: "Cooking cream", unit: "ml", categoryName: "Dairy" },
    { displayName: "Chicken stock powder", unit: "grams", categoryName: "Dry & grocery" },
  ],
  thai: [
    { displayName: "Coconut milk", unit: "ml", categoryName: "Dry & grocery" },
    { displayName: "Lemongrass", unit: "grams", categoryName: "Produce" },
    { displayName: "Thai red curry paste", unit: "grams", categoryName: "Sauces & condiments" },
    { displayName: "Fish sauce", unit: "ml", categoryName: "Sauces & condiments" },
  ],
  japanese: [
    { displayName: "Soy sauce", unit: "ml", categoryName: "Sauces & condiments" },
    { displayName: "Mirin", unit: "ml", categoryName: "Sauces & condiments" },
    { displayName: "Miso paste", unit: "grams", categoryName: "Sauces & condiments" },
    { displayName: "Sushi rice", unit: "grams", categoryName: "Dry & grocery" },
  ],
  mediterranean: [
    { displayName: "Olive oil", unit: "ml", categoryName: "Sauces & condiments" },
    { displayName: "Feta cheese", unit: "grams", categoryName: "Dairy" },
    { displayName: "Olives", unit: "grams", categoryName: "Produce" },
    { displayName: "Chickpeas", unit: "grams", categoryName: "Dry & grocery" },
  ],
  american_fast_food: [
    { displayName: "Mayonnaise", unit: "ml", categoryName: "Sauces & condiments" },
    { displayName: "Tomato ketchup", unit: "ml", categoryName: "Sauces & condiments" },
    { displayName: "Burger buns", unit: "pcs", categoryName: "Bakery & café" },
    { displayName: "French fries (frozen)", unit: "grams", categoryName: "Dry & grocery" },
  ],
  general: [
    { displayName: "Black pepper", unit: "grams", categoryName: "Spices" },
    { displayName: "Lemon", unit: "pcs", categoryName: "Produce" },
  ],
};

const CONCEPT: Record<string, StarterPackLine[]> = {
  cafe: [
    { displayName: "Coffee beans", unit: "grams", categoryName: "Beverages" },
    { displayName: "Tea leaves", unit: "grams", categoryName: "Beverages" },
    { displayName: "Sugar syrup", unit: "ml", categoryName: "Beverages" },
  ],
  bakery: [
    { displayName: "Baking powder", unit: "grams", categoryName: "Bakery & café" },
    { displayName: "Yeast", unit: "grams", categoryName: "Bakery & café" },
    { displayName: "Cocoa powder", unit: "grams", categoryName: "Bakery & café" },
  ],
  dessert: [
    { displayName: "Vanilla essence", unit: "ml", categoryName: "Bakery & café" },
    { displayName: "Chocolate compound", unit: "grams", categoryName: "Bakery & café" },
  ],
  juice_bar: [
    { displayName: "Mixed fruits", unit: "grams", categoryName: "Produce" },
    { displayName: "Ice cubes", unit: "pcs", categoryName: "Other" },
  ],
  pizza_shop: [
    { displayName: "Pizza cheese", unit: "grams", categoryName: "Dairy" },
    { displayName: "Pizza base premix", unit: "grams", categoryName: "Dry & grocery" },
  ],
  burger: [
    { displayName: "Burger patty (veg)", unit: "pcs", categoryName: "Dry & grocery" },
    { displayName: "Burger patty (chicken)", unit: "pcs", categoryName: "Protein" },
  ],
  grill: [
    { displayName: "Barbecue sauce", unit: "ml", categoryName: "Sauces & condiments" },
    { displayName: "Charcoal", unit: "kg", categoryName: "Other" },
  ],
  seafood: [
    { displayName: "Fish fillet", unit: "grams", categoryName: "Protein" },
    { displayName: "Prawns", unit: "grams", categoryName: "Protein" },
  ],
};

const CANONICAL_CUISINES = new Set(Object.keys(CUISINE));
const CANONICAL_CONCEPTS = new Set(Object.keys(CONCEPT));

export type BuildStarterPacksInput = {
  primary_cuisine: string;
  secondary_cuisine?: string | null;
  /** pure_veg skips meat/fish starter lines. */
  veg_profile: "pure_veg" | "mixed" | "non_veg";
  concept_flags?: string[];
  include_universal?: boolean;
};

/** Merged, de-duplicated lines (by normalized ingredient name). */
export const buildStarterPackLines = (input: BuildStarterPacksInput): StarterPackLine[] => {
  const primary = input.primary_cuisine.trim().toLowerCase().replace(/-/g, "_");
  const secondary = input.secondary_cuisine?.trim().toLowerCase().replace(/-/g, "_") ?? "";
  const veg = input.veg_profile;
  const concepts = Array.isArray(input.concept_flags) ? input.concept_flags : [];
  const includeUniversal = input.include_universal !== false;

  const chunks: StarterPackLine[] = [];
  if (includeUniversal) {
    chunks.push(...PACK_UNIVERSAL, ...PACK_VEG_BASE, ...PACK_DAIRY);
  }
  if (veg !== "pure_veg") {
    chunks.push(...PACK_NON_VEG);
  }

  const addCuisine = (key: string): void => {
    if (!CANONICAL_CUISINES.has(key)) {
      return;
    }
    chunks.push(...(CUISINE[key] ?? []));
  };
  addCuisine(primary);
  if (secondary && secondary !== primary) {
    addCuisine(secondary);
  }

  for (const raw of concepts) {
    const k = String(raw).trim().toLowerCase().replace(/-/g, "_");
    if (CANONICAL_CONCEPTS.has(k)) {
      chunks.push(...(CONCEPT[k] ?? []));
    }
  }

  const seen = new Set<string>();
  const out: StarterPackLine[] = [];
  for (const line of chunks) {
    const key = normalizeIngredientNameKey(line.displayName);
    if (!key || seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push(line);
  }
  return out;
};

export const applyStarterPackLines = (
  tx: Tx,
  lines: StarterPackLine[]
): { inserted: number; skipped: number } => {
  const cats = tx.select().from(ingredientCategories).all();
  const catByLower = new Map(cats.map((c) => [c.name.trim().toLowerCase(), c.id]));

  let inserted = 0;
  let skipped = 0;
  const now = new Date().toISOString();

  for (const line of lines) {
    const nameKey = normalizeIngredientNameKey(line.displayName);
    const exists = tx.select({ id: ingredients.id }).from(ingredients).where(eq(ingredients.nameKey, nameKey)).get();
    if (exists) {
      skipped += 1;
      continue;
    }
    const cid = catByLower.get(line.categoryName.trim().toLowerCase()) ?? null;
    tx.insert(ingredients)
      .values({
        name: line.displayName,
        nameKey,
        unit: line.unit,
        categoryId: cid ?? undefined,
        currentStock: 0,
        lowStockThreshold: 0,
        isActive: 1,
        createdAt: now,
        updatedAt: now,
      })
      .run();
    inserted += 1;
  }

  return { inserted, skipped };
};
