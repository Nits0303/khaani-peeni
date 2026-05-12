import { formatMoney } from "@renderer/lib/format-money";

export interface InvoicePrintPayload {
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
    tax_mode: string;
    gst_rate: number;
  };
  order: {
    id: number;
    order_type: string;
    table_name: string | null;
    customer_name: string | null;
    token_number: number | null;
  };
  lines: {
    item_name: string;
    variant_name: string;
    qty: number;
    unit_price_paise: number;
    line_total_paise: number;
    is_taxable: boolean;
    is_loyalty_reward?: boolean;
    modifiers: { name: string; qty: number; price_each_paise: number }[];
  }[];
  calc: {
    subtotal_paise: number;
    discount_amount_paise: number;
    tax_amount_paise: number;
    loyalty_gst_amount_paise?: number;
    gst_percent_display: number;
    additional_charges_amount_paise: number;
    charge_breakdown: { id: number; name: string; amount_paise: number }[];
    round_off_paise: number;
    final_total_paise: number;
  };
  discount_label: string | null;
  payment_mode_name: string;
  payment_status: string;
  served_by_name: string | null;
  billed_by_name: string | null;
  loyalty?: {
    points_earned: number;
    points_deducted: number;
    new_balance: number | null;
  };
  /** Optional banner: VOID, REVISED, or ORIGINAL (superseded version print). */
  invoice_state_label?: string | null;
}

const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const divider = (): string => `<div style="border-top:1px dashed #000;margin:8px 0;"></div>`;

const orderTypeBanner = (t: string): string => {
  const u = t.replace(/_/g, "-");
  return `*** ${u} ***`;
};

export const buildThermalInvoiceDocumentHtml = (p: InvoicePrintPayload): string => {
  const sym = p.outlet.currency_symbol;
  const gstRateLabel = (p.outlet.gst_rate / 100).toFixed(2).replace(/\.?0+$/, "");

  const metaRows: string[] = [];
  const now = new Date();
  const dt = now.toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });
  metaRows.push(
    `<div style="display:flex;justify-content:space-between;font-size:11px;"><span>Invoice No</span><span>${esc(p.receipt_number)}</span></div>`
  );
  metaRows.push(
    `<div style="display:flex;justify-content:space-between;font-size:11px;"><span>Date</span><span>${esc(dt)}</span></div>`
  );
  if (p.order.order_type === "DINE_IN") {
    metaRows.push(`<div style="font-size:11px;">Table: ${esc(p.order.table_name ?? "—")}</div>`);
  } else {
    metaRows.push(`<div style="font-size:11px;">Customer: ${esc(p.order.customer_name ?? "—")}</div>`);
  }
  if (p.order.token_number != null) {
    metaRows.push(`<div style="font-size:11px;">Token: #${p.order.token_number}</div>`);
  }
  metaRows.push(`<div style="font-size:11px;">Served By: ${esc(p.served_by_name ?? "—")}</div>`);
  metaRows.push(`<div style="font-size:11px;">Order ID: ${p.order.id}</div>`);

  let sn = 0;
  const itemRows: string[] = [];
  itemRows.push(
    `<div style="display:flex;font-size:10px;font-weight:bold;border-bottom:1px solid #000;padding-bottom:2px;">
      <span style="width:18px;">SN</span><span style="flex:1;">Item</span><span style="width:22px;text-align:right;">Qty</span>
      <span style="width:48px;text-align:right;">Price</span><span style="width:52px;text-align:right;">Amt</span>
    </div>`
  );
  for (const line of p.lines) {
    sn += 1;
    const name = `${line.item_name}${line.is_loyalty_reward ? " (Loyalty Deal)" : ""} (${line.variant_name})`;
    itemRows.push(
      `<div style="display:flex;font-size:10px;margin-top:4px;">
        <span style="width:18px;">${sn}</span><span style="flex:1;word-break:break-word;">${esc(name)}</span>
        <span style="width:22px;text-align:right;">${line.qty}</span>
        <span style="width:48px;text-align:right;">${formatMoney(sym, line.unit_price_paise).replace(sym, "")}</span>
        <span style="width:52px;text-align:right;">${formatMoney(sym, line.line_total_paise).replace(sym, "")}</span>
      </div>`
    );
    for (const m of line.modifiers) {
      const lineAmt = m.price_each_paise * m.qty * line.qty;
      itemRows.push(
        `<div style="font-size:9px;padding-left:18px;color:#333;">&gt; ${esc(m.name)} x${m.qty} ${formatMoney(sym, lineAmt)}</div>`
      );
    }
    if (line.is_taxable) {
      itemRows.push(
        `<div style="font-size:9px;padding-left:18px;color:#0369a1;">[GST ${gstRateLabel}%]</div>`
      );
    }
  }

  const totals: string[] = [];
  totals.push(
    `<div style="display:flex;justify-content:space-between;font-size:11px;"><span>Subtotal</span><span>${formatMoney(sym, p.calc.subtotal_paise)}</span></div>`
  );
  if (p.calc.tax_amount_paise > 0) {
    totals.push(
      `<div style="display:flex;justify-content:space-between;font-size:11px;"><span>GST (${gstRateLabel}%)</span><span>${formatMoney(sym, p.calc.tax_amount_paise)}</span></div>`
    );
  }
  if ((p.calc.loyalty_gst_amount_paise ?? 0) > 0) {
    totals.push(
      `<div style="display:flex;justify-content:space-between;font-size:10px;color:#555;"><span>GST on Loyalty Items</span><span>${formatMoney(sym, p.calc.loyalty_gst_amount_paise ?? 0)}</span></div>`
    );
  }
  if (p.calc.discount_amount_paise > 0) {
    totals.push(
      `<div style="display:flex;justify-content:space-between;font-size:11px;color:#15803d;"><span>Discount${p.discount_label ? ` (${esc(p.discount_label)})` : ""}</span><span>-${formatMoney(sym, p.calc.discount_amount_paise).slice(1)}</span></div>`
    );
  }
  if (p.calc.additional_charges_amount_paise > 0) {
    for (const c of p.calc.charge_breakdown) {
      if (c.amount_paise <= 0) {
        continue;
      }
      totals.push(
        `<div style="display:flex;justify-content:space-between;font-size:11px;"><span>${esc(c.name)}</span><span>${formatMoney(sym, c.amount_paise)}</span></div>`
      );
    }
  }
  const ro = p.calc.round_off_paise;
  const roSign = ro >= 0 ? "+" : "-";
  totals.push(
    `<div style="display:flex;justify-content:space-between;font-size:10px;color:#555;"><span>Round Off</span><span>${roSign}${formatMoney(sym, Math.abs(ro)).slice(1)}</span></div>`
  );
  totals.push(
    `<div style="display:flex;justify-content:space-between;font-size:14px;font-weight:bold;margin-top:6px;"><span>TOTAL</span><span>${formatMoney(sym, p.calc.final_total_paise)}</span></div>`
  );
  if (p.loyalty && (p.loyalty.points_deducted > 0 || p.loyalty.points_earned > 0)) {
    totals.push(
      `<div style="font-size:10px;margin-top:6px;text-align:center;">Points deducted: ${p.loyalty.points_deducted} | Points earned: ${p.loyalty.points_earned} | New balance: ${p.loyalty.new_balance ?? "—"} pts</div>`
    );
  }

  const stateBanner =
    p.invoice_state_label && p.invoice_state_label.trim()
      ? `<div style="text-align:center;font-weight:bold;font-size:12px;padding:6px 4px;border:2px solid #000;margin-bottom:4px;">${esc(p.invoice_state_label)}</div>${divider()}`
      : "";

  const inner = `
    ${stateBanner}
    <div style="text-align:center;font-weight:bold;font-size:14px;">${esc(p.outlet.shop_name)}</div>
    ${p.outlet.address ? `<div style="text-align:center;font-size:10px;">${esc(p.outlet.address)}</div>` : ""}
    ${p.outlet.phone ? `<div style="text-align:center;font-size:10px;">${esc(p.outlet.phone)}</div>` : ""}
    ${p.outlet.email ? `<div style="text-align:center;font-size:10px;">${esc(p.outlet.email)}</div>` : ""}
    ${p.outlet.gstin ? `<div style="text-align:center;font-size:10px;">GSTIN: ${esc(p.outlet.gstin)}</div>` : ""}
    ${p.outlet.fssai_number ? `<div style="text-align:center;font-size:10px;">FSSAI: ${esc(p.outlet.fssai_number)}</div>` : ""}
    ${divider()}
    <div style="text-align:center;font-weight:bold;font-size:12px;">${esc(orderTypeBanner(p.order.order_type))}</div>
    ${divider()}
    ${metaRows.join("")}
    ${divider()}
    ${itemRows.join("")}
    ${divider()}
    ${totals.join("")}
    ${divider()}
    <div style="font-size:11px;">Payment: ${esc(p.payment_mode_name)}</div>
    <div style="font-size:11px;">Status: ${esc(p.payment_status)}</div>
    ${divider()}
    <div style="text-align:center;font-size:11px;">Thank you for visiting!</div>
  `;

  return `<!DOCTYPE html><html><head><meta charset="utf-8"/><title>Invoice</title>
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
