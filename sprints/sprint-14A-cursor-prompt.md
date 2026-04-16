# Sprint 14A — Recipe Configuration Productivity & Stock Onboarding
## Cursor-Ready Prompt (extends Sprint 14)

---

You are building **khaani-peeni**, a restaurant POS desktop app. **Sprint 14** delivered the Stock module UI and server routes. **Sprint 14A** reduces time spent configuring **recipes** (per-variant ingredient lists) and **modifier ingredient maps**, without LLMs or paid APIs.

### Constraints (v1)

- **No** LLM, **no** paid OCR/vision APIs, **no** cloud menu parsing.
- Prefer **deterministic** flows: copy/paste, **recipe templates**, **CSV-ready APIs** (optional follow-up), **starter ingredient packs**, **case-insensitive ingredient identity** (`name_key`), **ingredient categories** for faster picker search.
- **Scan menu → auto recipes** is **out of scope** for v1; substitute with **CSV import** (later ticket) or **starter packs**.

---

## Goals

1. **Faster recipe editing** — copy recipe from another variant, paste, load/save **recipe templates**, optional **clone-from-variant** API.
2. **No duplicate stock rows** for casing/spacing — `name_key = normalize(name)` with **unique** constraint; create/import resolves existing row by `name_key`.
3. **Ingredient categories** — seeded defaults + list for filters; optional CRUD for admins (minimal v1: GET + create/rename if time).
4. **Starter ingredient packs** — universal + veg base + dairy + optional non-veg + **cuisine** + optional **concept** add-ons; **idempotent** apply (skip existing `name_key`).
5. **Kitchen profile on outlet** — store `kitchen_primary_cuisine`, `kitchen_secondary_cuisine`, `kitchen_veg_profile`, `kitchen_concept_flags`, `kitchen_starter_packs_applied_at` for UX defaults and “already applied” hints.

---

## Data Model

### `ingredient_categories`

- `id`, `name` (unique), `sort_order`.
- Seed: Universal, Produce, Dairy, Protein, Spices, Sauces & condiments, Dry & grocery, Bakery & café, Beverages, Other.

### `ingredients` (changes)

- Add `name_key` (text, **NOT NULL**, **unique**). Normalize: `trim`, lowercase, collapse internal whitespace.
- Drop **unique** on `name` (display name can differ in case; uniqueness is by `name_key`).
- Add optional `category_id` → `ingredient_categories`.

### `recipe_templates` / `recipe_template_lines`

- Template: `id`, `name` (unique), `created_at`.
- Line: `template_id`, `ingredient_id`, `quantity` > 0; unique `(template_id, ingredient_id)`. `ON DELETE CASCADE` from template.

### `outlet_config` (new columns)

- `kitchen_primary_cuisine` (text, nullable)
- `kitchen_secondary_cuisine` (text, nullable)
- `kitchen_veg_profile` (text, default `mixed`) — `pure_veg` | `mixed` | `non_veg`
- `kitchen_concept_flags` (text, nullable) — comma-separated or JSON string for café/bakery/etc.
- `kitchen_starter_packs_applied_at` (text ISO datetime, nullable)

---

## Server API (summary)

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/api/stock/ingredient-categories` | List categories (stock/menu users). |
| POST | `/api/stock/ingredient-categories` | Create category (`CAN_ADD_STOCK` or settings). |
| PATCH | `/api/stock/ingredient-categories/:id` | Rename / sort. |
| GET | `/api/stock/recipe-templates` | List templates. |
| GET | `/api/stock/recipe-templates/:id` | Template + lines. |
| POST | `/api/stock/recipe-templates` | Create template from name + lines. |
| DELETE | `/api/stock/recipe-templates/:id` | Remove template. |
| POST | `/api/stock/ingredients/apply-starter-packs` | Body: cuisines, veg_profile, concepts, include_universal; inserts missing ingredients. |
| POST | `/api/menu/variants/:targetId/recipe/clone-from/:sourceId` | Copy recipe lines (same quantities); `ACCESS_MENU`. |

**Existing routes** updated:

- `POST/PUT /api/stock/ingredients` — set/check `name_key`; duplicate = same `name_key`.
- `GET /api/stock/ingredients` — include `category_id`, `category_name` when joined.
- `GET /api/menu/variants/:id/recipe` — `stock_ingredients[]` includes `category_id`, `category_name` for picker filters.

**Settings** `GET/PUT /outlet` — serialize/patch kitchen fields.

---

## Starter packs (logic)

- **Layers:** universal, veg_base, dairy, non_veg (if profile allows), **cuisine** (`indian`, `chinese`, `italian`, `mexican`, `continental`, `thai`, `japanese`, `mediterranean`, `american_fast_food`, `general`), **concept** (`cafe`, `bakery`, `dessert`, `juice_bar`, `pizza_shop`, `burger`, `grill`, `seafood`).
- Merge = **union** by `name_key`; each line: `displayName`, `unit` (allowed stock units), `categoryName` (resolve to category id).
- **Apply:** transaction; `INSERT OR IGNORE` / select-by-`name_key` skip; no ledger entries (stock 0).

---

## Renderer

### `IngredientMappingModal` (recipe + modifier modes)

- **Copy recipe** — clipboard JSON (`variantId`, `lines`).
- **Paste recipe** — validate lines against current `stock_ingredients` / `internal_items`; drop missing with toast.
- **Category filter** — dropdown; filter left-hand search list.
- **Templates** — dropdown “Load template…”; fetch lines and merge into staged state (replace or clear-then-load).
- **Save as template** — prompt name; `POST` template.

### Stock module

- **Starter ingredients** button (e.g. `CAN_ADD_STOCK`): modal — primary cuisine, secondary optional, veg profile, concept checkboxes, preview count → `POST apply-starter-packs`.

### Restaurant Settings (optional same sprint)

- Kitchen profile fields mirroring outlet API so defaults align with starter modal.

---

## Migration

- `0006_sprint14a_recipe_productivity.sql` — categories + seed, `ingredients.name_key`/`category_id`, dedupe update, unique index swap, `recipe_templates*`, `outlet_config` columns.

---

## Out of scope (14A follow-ups)

- CSV bulk recipe import (spec ready; implement in 14B or later).
- Full category delete with reassignment UX.
- Modifier recipe templates separate table (reuse same templates filtered to raw ingredients only, or document limitation).

---

## Acceptance

- Typecheck passes; existing recipe save/deduction unchanged.
- Creating “Paneer” then “paneer” fails with clear duplicate (same `name_key`).
- Starter apply twice does **not** duplicate ingredients.
- Copy/paste and template load reduce clicks for second similar dish (UAT).
