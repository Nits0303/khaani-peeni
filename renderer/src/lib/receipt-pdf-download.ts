import { apiGet } from "@renderer/lib/api";
import type { InvoicePrintPayload } from "@renderer/lib/invoice-print-html";
import type { BanquetReceiptPrintPayload } from "@renderer/lib/banquet-receipt-html";
import { buildBanquetReceiptHtml } from "@renderer/lib/banquet-receipt-html";
import { buildReceiptPdfHtml } from "@renderer/lib/receipt-pdf-html";
import { logExportEvent, savePdfFromHtml } from "@renderer/utils/exportUtils";

const sanitize = (raw: string): string => raw.replace(/[\\/:*?"<>|\s]+/g, "_").replace(/_+/g, "_");

export interface ReceiptDownloadResult {
  success: boolean;
  filePath?: string;
}

/**
 * Fetch the PDF data for a (non-banquet) receipt and let the user save it
 * via the system Save dialog. Audits as `RECEIPT_DOWNLOADED_PDF`.
 */
export const downloadReceiptPdf = async (
  token: string | null,
  receiptId: number,
  options?: { label?: "VOID" | "REVISED" | "ORIGINAL" | null; version?: number | null }
): Promise<ReceiptDownloadResult> => {
  if (!token) {
    return { success: false };
  }
  try {
    const params = new URLSearchParams();
    if (options?.label) {
      params.set("label", options.label);
    }
    if (options?.version != null) {
      params.set("version", String(options.version));
    }
    const qs = params.toString();
    const url = `/api/receipts/${receiptId}/pdf-data${qs ? `?${qs}` : ""}`;
    const data = await apiGet<{ print: InvoicePrintPayload }>(url, token);
    if (!data?.print) {
      return { success: false };
    }
    const html = buildReceiptPdfHtml(data.print);
    const filename = `Receipt_${sanitize(data.print.receipt_number)}.pdf`;
    const result = await savePdfFromHtml(filename, html, { pageSize: "A5" });
    if (result.success) {
      await logExportEvent(token, {
        action: "RECEIPT_DOWNLOADED_PDF",
        entity_type: "receipt",
        entity_id: receiptId,
        new_value: { receipt_number: data.print.receipt_number, filename },
      });
    }
    return result;
  } catch {
    return { success: false };
  }
};

/**
 * Save an already-fetched banquet receipt payload (or one freshly fetched
 * via `/payments/:rid/print`) as a PDF. Audits as `BANQUET_RECEIPT_DOWNLOADED_PDF`.
 */
export const downloadBanquetReceiptPdf = async (
  token: string | null,
  payload: BanquetReceiptPrintPayload,
  options?: { bookingId?: number | null }
): Promise<ReceiptDownloadResult> => {
  if (!payload) {
    return { success: false };
  }
  try {
    const banquetSlug = sanitize(payload.booking.banquet_name || "Banquet");
    const filename = `BanquetAdvance_${payload.booking.id}_${banquetSlug}.pdf`;
    const html = buildBanquetReceiptHtml(payload);
    const result = await savePdfFromHtml(filename, html, { pageSize: "A5" });
    if (result.success) {
      await logExportEvent(token, {
        action: "BANQUET_RECEIPT_DOWNLOADED_PDF",
        entity_type: "banquet_receipt",
        entity_id: options?.bookingId ?? payload.booking.id ?? null,
        new_value: {
          receipt_number: payload.receipt_number,
          booking_id: payload.booking.id,
          filename,
        },
      });
    }
    return result;
  } catch {
    return { success: false };
  }
};
