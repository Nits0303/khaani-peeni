import { desc, like } from "drizzle-orm";
import type { getDb } from "../db";
import { banquetReceipts, receipts } from "../db/schema";

/** Next `YYYY-MM-DD-XXXXX` receipt number shared by sales receipts and banquet advance receipts. */
export const nextDailyReceiptNumber = (db: ReturnType<typeof getDb>, serviceDateYmd: string): string => {
  const prefix = `${serviceDateYmd}-`;
  const pattern = `${prefix}%`;
  const lastR = db
    .select({ n: receipts.receiptNumber })
    .from(receipts)
    .where(like(receipts.receiptNumber, pattern))
    .orderBy(desc(receipts.receiptNumber))
    .limit(1)
    .get();
  const lastB = db
    .select({ n: banquetReceipts.receiptNumber })
    .from(banquetReceipts)
    .where(like(banquetReceipts.receiptNumber, pattern))
    .orderBy(desc(banquetReceipts.receiptNumber))
    .limit(1)
    .get();
  let next = 1;
  const parse = (s: string | undefined): number => {
    if (!s) {
      return 0;
    }
    const parts = s.split("-");
    const tail = parts[parts.length - 1];
    const n = Number.parseInt(tail ?? "", 10);
    return Number.isInteger(n) ? n : 0;
  };
  next = Math.max(parse(lastR?.n), parse(lastB?.n)) + 1;
  return `${prefix}${String(next).padStart(5, "0")}`;
};
