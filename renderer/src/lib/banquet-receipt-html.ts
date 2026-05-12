import { formatMoney } from "@renderer/lib/format-money";

/**
 * Self-contained print payload for a banquet receipt. Built by the server
 * (`server/src/routes/banquets.ts → buildBanquetReceiptPrintPayload`) and
 * consumed both at booking time (for the advance receipt) and from the edit
 * modal "Record payment" / "Print" actions.
 */
export interface BanquetReceiptPrintPayload {
  receipt_number: string;
  outlet: {
    shop_name: string;
    address: string | null;
    phone: string | null;
    email: string | null;
    gstin: string | null;
    fssai_number: string | null;
    currency_symbol: string;
    currency_code: string;
  };
  booking: {
    id: number;
    banquet_name: string;
    customer_name: string;
    customer_phone: string | null;
    event_type: string;
    guest_count: number;
    start_time: string;
    end_time: string;
  };
  payment: {
    amount_paise: number;
    payment_mode_name: string;
    notes: string | null;
    issued_at: string;
    issued_by_name: string;
    payment_kind: "ADVANCE" | "PAYMENT" | "FINAL_SETTLEMENT";
    payment_index?: { current: number; total: number };
  };
  totals: {
    total_amount_paise: number;
    paid_so_far_paise: number;
    outstanding_paise: number;
  };
}

const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const divider = (): string => `<div style="border-top:1px dashed #000;margin:8px 0;"></div>`;

const kindBanner = (
  kind: BanquetReceiptPrintPayload["payment"]["payment_kind"],
  index?: BanquetReceiptPrintPayload["payment"]["payment_index"]
): string => {
  switch (kind) {
    case "ADVANCE":
      return "*** BANQUET — ADVANCE PAYMENT ***";
    case "FINAL_SETTLEMENT":
      return "*** BANQUET — FINAL SETTLEMENT ***";
    case "PAYMENT":
    default:
      return index
        ? `*** BANQUET — PAYMENT ${index.current} OF ${index.total} ***`
        : "*** BANQUET — PAYMENT ***";
  }
};

/**
 * Format the booking's wall-clock start/end strings (`YYYY-MM-DDTHH:MM[:SS]`)
 * into a human-friendly "12 May 2026, 08:30 PM" form. Note the value is the
 * user-entered local clock, not UTC, so we deliberately don't pass it through
 * `new Date()` which would shift by the browser's TZ offset.
 */
const formatBanquetClock = (raw: string): string => {
  if (!raw || raw.length < 16) return raw || "—";
  const [date, time] = raw.split(/[T ]/, 2);
  if (!date || !time) return raw;
  const [y, m, d] = date.split("-").map((s) => Number.parseInt(s, 10));
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return raw;
  const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const [hStr, minStr] = time.split(":");
  let h = Number.parseInt(hStr ?? "0", 10);
  const min = minStr ?? "00";
  const ampm = h >= 12 ? "PM" : "AM";
  if (h === 0) h = 12;
  else if (h > 12) h -= 12;
  return `${d} ${monthNames[m - 1]} ${y}, ${String(h).padStart(2, "0")}:${min} ${ampm}`;
};

const formatIssuedAt = (iso: string): string => {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso;
  const d = new Date(t);
  return d.toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });
};

export const buildBanquetReceiptHtml = (p: BanquetReceiptPrintPayload): string => {
  const sym = p.outlet.currency_symbol;

  const header = `
    <div style="text-align:center;font-weight:bold;font-size:14px;">${esc(p.outlet.shop_name)}</div>
    ${p.outlet.address ? `<div style="text-align:center;font-size:10px;">${esc(p.outlet.address)}</div>` : ""}
    ${p.outlet.phone ? `<div style="text-align:center;font-size:10px;">${esc(p.outlet.phone)}</div>` : ""}
    ${p.outlet.email ? `<div style="text-align:center;font-size:10px;">${esc(p.outlet.email)}</div>` : ""}
    ${p.outlet.gstin ? `<div style="text-align:center;font-size:10px;">GSTIN: ${esc(p.outlet.gstin)}</div>` : ""}
    ${p.outlet.fssai_number ? `<div style="text-align:center;font-size:10px;">FSSAI: ${esc(p.outlet.fssai_number)}</div>` : ""}
  `;

  const banner = `<div style="text-align:center;font-weight:bold;font-size:12px;">${esc(
    kindBanner(p.payment.payment_kind, p.payment.payment_index)
  )}</div>`;

  const metaRows = `
    <div style="display:flex;justify-content:space-between;font-size:11px;"><span>Receipt No</span><span>${esc(
      p.receipt_number
    )}</span></div>
    <div style="display:flex;justify-content:space-between;font-size:11px;"><span>Issued</span><span>${esc(
      formatIssuedAt(p.payment.issued_at)
    )}</span></div>
    <div style="font-size:11px;">Issued By: ${esc(p.payment.issued_by_name)}</div>
  `;

  const bookingBlock = `
    <div style="font-size:11px;font-weight:bold;">${esc(p.booking.banquet_name)}</div>
    <div style="font-size:11px;">${esc(p.booking.event_type)} · ${p.booking.guest_count} guests</div>
    <div style="font-size:11px;">From: ${esc(formatBanquetClock(p.booking.start_time))}</div>
    <div style="font-size:11px;">To: ${esc(formatBanquetClock(p.booking.end_time))}</div>
    <div style="font-size:11px;margin-top:4px;">Customer: ${esc(p.booking.customer_name)}</div>
    ${
      p.booking.customer_phone
        ? `<div style="font-size:11px;">Phone: ${esc(p.booking.customer_phone)}</div>`
        : ""
    }
  `;

  const paymentBlock = `
    <div style="text-align:center;font-size:22px;font-weight:bold;margin:6px 0;">
      ${formatMoney(sym, p.payment.amount_paise)}
    </div>
    <div style="display:flex;justify-content:space-between;font-size:11px;"><span>Mode</span><span>${esc(
      p.payment.payment_mode_name
    )}</span></div>
    ${
      p.payment.notes
        ? `<div style="font-size:10px;color:#444;margin-top:2px;">Note: ${esc(p.payment.notes)}</div>`
        : ""
    }
  `;

  const totalsBlock = `
    <div style="display:flex;justify-content:space-between;font-size:11px;"><span>Total amount</span><span>${formatMoney(
      sym,
      p.totals.total_amount_paise
    )}</span></div>
    <div style="display:flex;justify-content:space-between;font-size:11px;"><span>Paid (incl. this)</span><span>${formatMoney(
      sym,
      p.totals.paid_so_far_paise
    )}</span></div>
    <div style="display:flex;justify-content:space-between;font-size:11px;font-weight:bold;">
      <span>${p.totals.outstanding_paise > 0 ? "Outstanding" : "Settled"}</span>
      <span>${formatMoney(sym, p.totals.outstanding_paise)}</span>
    </div>
  `;

  const footer =
    p.totals.outstanding_paise > 0
      ? `<div style="text-align:center;font-size:11px;">Balance due at event time.</div>`
      : `<div style="text-align:center;font-size:11px;">Payment complete. Thank you!</div>`;

  const inner = `
    ${header}
    ${divider()}
    ${banner}
    ${divider()}
    ${metaRows}
    ${divider()}
    ${bookingBlock}
    ${divider()}
    ${paymentBlock}
    ${divider()}
    ${totalsBlock}
    ${divider()}
    ${footer}
  `;

  return `<!DOCTYPE html><html><head><meta charset="utf-8"/><title>Banquet Receipt</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: ui-monospace, "Cascadia Mono", "Segoe UI Mono", Menlo, Consolas, monospace; background: #e8e8e8; color: #000; }
    .no-print { background: #302e30; padding: 10px; display: flex; gap: 8px; justify-content: center; }
    .no-print button { padding: 8px 16px; cursor: pointer; font-size: 13px; border-radius: 6px; border: none; }
    .no-print button.primary { background: #f97316; color: #1a1a1a; font-weight: 600; }
    .no-print button.secondary { background: #4b5563; color: #fff; }
    .sheet { width: 302px; margin: 12px auto; background: #fff; padding: 12px 8px 24px; box-shadow: 0 2px 8px rgba(0,0,0,0.15); }
    @media print {
      body { background: #fff; }
      .no-print { display: none !important; }
      .sheet { margin: 0; box-shadow: none; width: 302px; }
    }
  </style></head><body>
  <div class="no-print">
    <button type="button" class="primary" onclick="window.kpInvoicePrint && window.kpInvoicePrint.print()">Print</button>
    <button type="button" class="secondary" onclick="window.kpInvoicePrint && window.kpInvoicePrint.close()">Close</button>
  </div>
  <div class="sheet">${inner}</div>
  </body></html>`;
};
