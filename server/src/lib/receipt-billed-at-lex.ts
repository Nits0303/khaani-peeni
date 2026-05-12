import { sql, type SQL } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";

/**
 * `billed_at` is written with `Date#toISOString()` (`...T...Z`) while analytics/dashboard bounds use
 * `formatSqliteUtcComparator` (`YYYY-MM-DD HH:MM:SS`). Lexicographic `lte` breaks because ` ` sorts
 * before `T` for the same calendar date. Map both sides to comparable UTC wall substrings.
 */
export const receiptBilledAtLexUtc = (col: SQLiteColumn): SQL<string> =>
  sql<string>`substr(replace(replace(${col}, 'T', ' '), 'Z', ''), 1, 19)`;
