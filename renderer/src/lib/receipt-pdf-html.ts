import { formatMoney } from "@renderer/lib/format-money";
import type { InvoicePrintPayload } from "@renderer/lib/invoice-print-html";

const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const divider = (): string => `<div style="border-top:1px dashed #000;margin:8px 0;"></div>`;

const orderTypeBanner = (t: string): string => `*** ${t.replace(/_/g, "-")} ***`;

const stateBadgeStyle = (label: string | null | undefined): { color: string; label: string } | null => {
  if (!label) {
    return null;
  }
  if (label === "VOID") {
    return { color: "#d24343cf", label: "VOID" };
  }
  if (label === "REVISED") {
    return { color: "#b45309", label: "REVISED" };
  }
  if (label === "ORIGINAL") {
    return { color: "#d24343cf", label: "ORIGINAL" };
  }
  return null;
};

/**
 * PDF-targeted HTML for a regular outlet receipt. Reuses the same content
 * shape as the thermal invoice but:
 *   - omits the on-screen Print / Close toolbar so the PDF is clean,
 *   - colours the state banner (VOID red, REVISED amber, ORIGINAL red),
 *   - paints a diagonal `SUPERSEDED` watermark when the label is `ORIGINAL`.
 */
export const buildReceiptPdfHtml = (p: InvoicePrintPayload): string => {
  const sym = p.outlet.currency_symbol;
  const gstRateLabel = (p.outlet.gst_rate / 100).toFixed(2).replace(/\.?0+$/, "");
  const state = stateBadgeStyle(p.invoice_state_label ?? null);
  const showSuperseded = p.invoice_state_label === "ORIGINAL";

  const metaRows: string[] = [];
  const now = new Date();
  const dt = now.toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });
  metaRows.push(
    `<div style="display:flex;justify-content:space-between;font-size:11px;"><span>Invoice No</span><span>${esc(
      p.receipt_number
    )}</span></div>`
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
      itemRows.push(`<div style="font-size:9px;padding-left:18px;color:#0369a1;">[GST ${gstRateLabel}%]</div>`);
    }
  }

  const totals: string[] = [];
  totals.push(
    `<div style="display:flex;justify-content:space-between;font-size:11px;"><span>Subtotal</span><span>${formatMoney(
      sym,
      p.calc.subtotal_paise
    )}</span></div>`
  );
  if (p.calc.tax_amount_paise > 0) {
    totals.push(
      `<div style="display:flex;justify-content:space-between;font-size:11px;"><span>GST (${gstRateLabel}%)</span><span>${formatMoney(
        sym,
        p.calc.tax_amount_paise
      )}</span></div>`
    );
  }
  if ((p.calc.loyalty_gst_amount_paise ?? 0) > 0) {
    totals.push(
      `<div style="display:flex;justify-content:space-between;font-size:10px;color:#555;"><span>GST on Loyalty Items</span><span>${formatMoney(
        sym,
        p.calc.loyalty_gst_amount_paise ?? 0
      )}</span></div>`
    );
  }
  if (p.calc.discount_amount_paise > 0) {
    totals.push(
      `<div style="display:flex;justify-content:space-between;font-size:11px;color:#15803d;"><span>Discount${
        p.discount_label ? ` (${esc(p.discount_label)})` : ""
      }</span><span>-${formatMoney(sym, p.calc.discount_amount_paise).slice(1)}</span></div>`
    );
  }
  if (p.calc.additional_charges_amount_paise > 0) {
    for (const c of p.calc.charge_breakdown) {
      if (c.amount_paise <= 0) {
        continue;
      }
      totals.push(
        `<div style="display:flex;justify-content:space-between;font-size:11px;"><span>${esc(c.name)}</span><span>${formatMoney(
          sym,
          c.amount_paise
        )}</span></div>`
      );
    }
  }
  const ro = p.calc.round_off_paise;
  const roSign = ro >= 0 ? "+" : "-";
  totals.push(
    `<div style="display:flex;justify-content:space-between;font-size:10px;color:#555;"><span>Round Off</span><span>${roSign}${formatMoney(
      sym,
      Math.abs(ro)
    ).slice(1)}</span></div>`
  );
  totals.push(
    `<div style="display:flex;justify-content:space-between;font-size:14px;font-weight:bold;margin-top:6px;"><span>TOTAL</span><span>${formatMoney(
      sym,
      p.calc.final_total_paise
    )}</span></div>`
  );
  if (p.loyalty && (p.loyalty.points_deducted > 0 || p.loyalty.points_earned > 0)) {
    totals.push(
      `<div style="font-size:10px;margin-top:6px;text-align:center;">Points deducted: ${p.loyalty.points_deducted} | Points earned: ${p.loyalty.points_earned} | New balance: ${p.loyalty.new_balance ?? "—"} pts</div>`
    );
  }

  const stateBanner = state
    ? `<div style="text-align:center;font-weight:bold;font-size:14px;padding:6px 4px;border:2px solid ${state.color};color:${state.color};margin-bottom:4px;">${esc(
        state.label
      )}</div>${divider()}`
    : "";

  const watermark = showSuperseded
    ? `<div style="position:fixed;top:42%;left:50%;transform:translate(-50%,-50%) rotate(-35deg);font-size:72px;font-weight:900;color:#d24343cf;opacity:0.12;pointer-events:none;letter-spacing:0.1em;z-index:0;">SUPERSEDED</div>`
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

  return `<!DOCTYPE html><html><head><meta charset="utf-8"/><title>Receipt ${esc(p.receipt_number)}</title>
  <style>
    * { box-sizing: border-box; }
    @page { size: A5; margin: 6mm; }
    html, body { margin: 0; padding: 0; font-family: ui-monospace, "Cascadia Mono", "Segoe UI Mono", Menlo, Consolas, monospace; background: #fff; color: #000; }
    .sheet { width: 100%; max-width: 360px; margin: 0 auto; background: #fff; padding: 8px; position: relative; z-index: 1; }
  </style></head><body>
  ${watermark}
  <div class="sheet">${inner}</div>
  </body></html>`;
};
