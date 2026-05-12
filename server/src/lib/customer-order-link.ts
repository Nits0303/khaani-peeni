import { eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { customers, schema } from "../db/schema";
import { toDisplayName } from "./display-name";
import { isValidPhone, normalizePhoneDigits } from "./phone-validation";

type Db = BetterSQLite3Database<typeof schema>;

/**
 * Strip non-digits — must mirror the app-wide rule defined in
 * `lib/phone-validation`. A 10-digit normalised form is what we store and
 * compare with everywhere else.
 */
export const normalizeOrderPhone = (raw: string): string => normalizePhoneDigits(raw);

export const isValidOrderPhone = (normalized: string): boolean => isValidPhone(normalized);

export function parseKnownNamesJson(raw: string | null | undefined): string[] {
  if (raw == null || !String(raw).trim()) {
    return [];
  }
  try {
    const j = JSON.parse(String(raw)) as unknown;
    if (!Array.isArray(j)) {
      return [];
    }
    return j.filter((x): x is string => typeof x === "string" && x.trim() !== "");
  } catch {
    return [];
  }
}

function addNameDeduped(list: string[], name: string): string[] {
  const n = name.trim();
  if (!n) {
    return list;
  }
  const lower = n.toLowerCase();
  if (list.some((x) => x.toLowerCase() === lower)) {
    return list;
  }
  return [...list, n];
}

/**
 * Find or create customer by phone; merge display name into known_names; set `name` to this order's name.
 * `rawName` may be pre–title-cased or raw; it is normalized with toDisplayName.
 * Returns customer id.
 */
export function resolveOrCreateCustomerForOrder(db: Db, rawName: string, rawPhone: string): number {
  const phone = normalizeOrderPhone(rawPhone);
  if (!isValidOrderPhone(phone)) {
    throw new Error("INVALID_PHONE");
  }
  const name = toDisplayName(rawName);
  if (!name) {
    throw new Error("NAME_REQUIRED");
  }

  const existing = db.select().from(customers).where(eq(customers.phone, phone)).get();
  const now = new Date().toISOString();

  if (existing) {
    let list = parseKnownNamesJson(existing.knownNames);
    if (list.length === 0 && existing.name?.trim()) {
      list = [existing.name.trim()];
    }
    list = addNameDeduped(list, name);
    db.update(customers)
      .set({
        name,
        knownNames: JSON.stringify(list),
        updatedAt: now,
      })
      .where(eq(customers.id, existing.id))
      .run();
    return existing.id;
  }

  const ins = db
    .insert(customers)
    .values({
      name,
      phone,
      knownNames: JSON.stringify([name]),
      email: null,
      address: null,
      loyaltyPoints: 0,
      totalSpend: 0,
      visitCount: 0,
      lastVisit: null,
      isActive: 1,
      updatedAt: now,
    })
    .returning()
    .get();
  if (!ins) {
    throw new Error("INSERT_FAILED");
  }
  return ins.id;
}
