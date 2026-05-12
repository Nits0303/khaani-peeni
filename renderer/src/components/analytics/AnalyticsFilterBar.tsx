import { useMemo, useState } from "react";
import { ChevronDown, Download, FileSpreadsheet, FileText, Loader2, RefreshCw } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@renderer/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@renderer/components/ui/popover";
import { Calendar } from "@renderer/components/ui/calendar";
import { formatIsoDate, parseIsoDate } from "@renderer/components/ui/date-picker";
import { cn } from "@renderer/lib/utils";
import type {
  DatePreset,
  OrderTypeFilter,
  PaymentFilter,
} from "@renderer/stores/analytics-store";

export type ExportFormat = "csv" | "pdf";

export interface AnalyticsFilterValue {
  datePreset: DatePreset;
  dateFrom: string;
  dateTo: string;
  orderType: OrderTypeFilter;
  paymentStatus: PaymentFilter;
}

export interface AnalyticsFilterBarProps {
  showOrderType?: boolean;
  showPaymentStatus?: boolean;
  value: AnalyticsFilterValue;
  onDatePresetChange: (preset: DatePreset) => void;
  onCustomDateApply: (from: string, to: string) => void;
  onOrderTypeChange: (t: OrderTypeFilter) => void;
  onPaymentStatusChange: (p: PaymentFilter) => void;
  onRefresh: () => void;
  isRefreshing?: boolean;
  lastUpdatedLabel?: string;
  onExport: (format: ExportFormat) => void;
  isExporting?: boolean;
  exportDefaultFormat: ExportFormat;
  onExportDefaultFormatChange?: (fmt: ExportFormat) => void;
  sectionLabel?: string;
  customMaxDays?: number;
  cacheExpiredHint?: boolean;
}

interface PillProps {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
  title?: string;
  disabled?: boolean;
  trailingIcon?: React.ReactNode;
}

const pillBaseStyle: React.CSSProperties = {
  height: 32,
  padding: "0 14px",
  borderRadius: 6,
  fontSize: 13,
  fontWeight: 500,
  display: "inline-flex",
  alignItems: "center",
  gap: 6,
  border: "none",
  cursor: "pointer",
  transition: "filter 150ms ease, background 150ms ease, color 150ms ease",
  whiteSpace: "nowrap",
};

const Pill = ({ active, onClick, children, title, disabled, trailingIcon }: PillProps): JSX.Element => (
  <button
    type="button"
    title={title}
    onClick={onClick}
    disabled={disabled}
    className="kp-filter-pill"
    style={{
      ...pillBaseStyle,
      background: active ? "var(--accent)" : "var(--bg-modal)",
      color: active ? "#fff" : "var(--fg-muted)",
      opacity: disabled ? 0.55 : 1,
      cursor: disabled ? "not-allowed" : "pointer",
    }}
  >
    {children}
    {trailingIcon}
  </button>
);

const Divider = (): JSX.Element => (
  <div
    aria-hidden
    style={{
      width: 1,
      height: 20,
      background: "var(--bg-modal)",
      margin: "0 16px",
      flexShrink: 0,
    }}
  />
);

const formatCaption = (ymd: string): string => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) {
    return ymd || "—";
  }
  return ymd;
};

const daysInclusive = (from: string, to: string): number => {
  const a = new Date(`${from}T12:00:00Z`).getTime();
  const b = new Date(`${to}T12:00:00Z`).getTime();
  return Math.floor((b - a) / 86400000) + 1;
};

interface CustomDateRangePopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialFrom: string;
  initialTo: string;
  maxDays: number;
  onApply: (from: string, to: string) => void;
  onClear: () => void;
  trigger: React.ReactNode;
}

const CustomDateRangePopover = ({
  open,
  onOpenChange,
  initialFrom,
  initialTo,
  maxDays,
  onApply,
  onClear,
  trigger,
}: CustomDateRangePopoverProps): JSX.Element => {
  const [draft, setDraft] = useState<{ from?: Date; to?: Date }>({
    from: parseIsoDate(initialFrom),
    to: parseIsoDate(initialTo),
  });

  const handleOpenChange = (next: boolean): void => {
    if (next) {
      setDraft({ from: parseIsoDate(initialFrom), to: parseIsoDate(initialTo) });
    }
    onOpenChange(next);
  };

  const fromIso = draft.from ? formatIsoDate(draft.from) : "";
  const toIso = draft.to ? formatIsoDate(draft.to) : "";
  const valid = Boolean(draft.from && draft.to);
  const span = valid ? daysInclusive(fromIso, toIso) : 0;
  const overLimit = valid && span > maxDays;
  const canApply = valid && !overLimit;

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent align="start" className="w-auto p-3">
        <Calendar
          mode="range"
          numberOfMonths={2}
          selected={draft as never}
          onSelect={(range: { from?: Date; to?: Date } | undefined) => setDraft(range ?? {})}
          defaultMonth={draft.from ?? new Date()}
          captionLayout="dropdown"
        />
        <div
          style={{
            marginTop: 8,
            fontSize: 11,
            minHeight: 16,
            textAlign: "center",
            color: overLimit ? "var(--fg-red)" : "var(--fg-muted)",
          }}
        >
          {!valid ? (
            <span>Pick a start and end date</span>
          ) : overLimit ? (
            <span>Max {maxDays}-day range for your role.</span>
          ) : (
            <span>
              {span} day{span === 1 ? "" : "s"} selected
            </span>
          )}
        </div>
        <div
          style={{
            marginTop: 10,
            borderTop: "1px solid var(--bg-modal)",
            paddingTop: 10,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <button
            type="button"
            onClick={() => {
              setDraft({ from: undefined, to: undefined });
              onClear();
            }}
            style={{
              background: "transparent",
              color: "var(--fg-muted)",
              border: "none",
              cursor: "pointer",
              fontSize: 12,
              padding: "4px 8px",
              borderRadius: 4,
              transition: "color 150ms ease",
            }}
            onMouseEnter={(event) => {
              (event.currentTarget as HTMLButtonElement).style.color = "var(--fg-red)";
            }}
            onMouseLeave={(event) => {
              (event.currentTarget as HTMLButtonElement).style.color = "var(--fg-muted)";
            }}
          >
            Clear
          </button>
          <button
            type="button"
            disabled={!canApply}
            onClick={() => {
              if (!canApply) return;
              onApply(fromIso, toIso);
            }}
            style={{
              background: canApply ? "var(--accent)" : "var(--bg-modal)",
              color: canApply ? "#fff" : "var(--fg-muted)",
              border: "none",
              borderRadius: 6,
              padding: "6px 14px",
              fontSize: 12,
              fontWeight: 600,
              cursor: canApply ? "pointer" : "not-allowed",
              opacity: canApply ? 1 : 0.6,
              transition: "background 150ms ease, opacity 150ms ease",
            }}
          >
            Apply
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
};

const datePresets: { id: DatePreset; label: string }[] = [
  { id: "TODAY", label: "Today" },
  { id: "YESTERDAY", label: "Yesterday" },
  { id: "LAST_7", label: "Last 7 Days" },
  { id: "THIS_MONTH", label: "This Month" },
];

const orderTypeOptions: { id: OrderTypeFilter; label: string }[] = [
  { id: "ALL", label: "All" },
  { id: "DINE_IN", label: "Dine-in" },
  { id: "TAKEAWAY", label: "Takeaway" },
  { id: "DELIVERY", label: "Delivery" },
];

const paymentOptions: { id: PaymentFilter; label: string }[] = [
  { id: "ALL", label: "All" },
  { id: "PAID", label: "Paid" },
  { id: "NOT_PAID", label: "Not Paid" },
];

export const AnalyticsFilterBar = ({
  showOrderType = false,
  showPaymentStatus = false,
  value,
  onDatePresetChange,
  onCustomDateApply,
  onOrderTypeChange,
  onPaymentStatusChange,
  onRefresh,
  isRefreshing,
  lastUpdatedLabel,
  onExport,
  isExporting,
  exportDefaultFormat,
  onExportDefaultFormatChange,
  customMaxDays = 31,
  cacheExpiredHint,
}: AnalyticsFilterBarProps): JSX.Element => {
  const [customOpen, setCustomOpen] = useState(false);
  const showDividerBeforeOrderType = showOrderType;

  const exportLabel = useMemo(
    () => (exportDefaultFormat === "pdf" ? "Export PDF" : "Export CSV"),
    [exportDefaultFormat]
  );

  const datePillsBlock = (
    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
      {datePresets.map((p) => (
        <Pill
          key={p.id}
          active={value.datePreset === p.id}
          onClick={() => {
            setCustomOpen(false);
            onDatePresetChange(p.id);
          }}
        >
          {p.label}
        </Pill>
      ))}
      <CustomDateRangePopover
        open={customOpen}
        onOpenChange={setCustomOpen}
        initialFrom={value.dateFrom}
        initialTo={value.dateTo}
        maxDays={customMaxDays}
        onApply={(from, to) => {
          onCustomDateApply(from, to);
          setCustomOpen(false);
        }}
        onClear={() => {
          onDatePresetChange("TODAY");
          setCustomOpen(false);
        }}
        trigger={
          <button
            type="button"
            className="kp-filter-pill"
            style={{
              ...pillBaseStyle,
              background: value.datePreset === "CUSTOM" ? "var(--accent)" : "var(--bg-modal)",
              color: value.datePreset === "CUSTOM" ? "#fff" : "var(--fg-muted)",
            }}
          >
            Custom
            <ChevronDown size={14} aria-hidden />
          </button>
        }
      />
    </div>
  );

  const orderTypePillsBlock = showOrderType ? (
    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
      {orderTypeOptions.map((o) => (
        <Pill
          key={o.id}
          active={value.orderType === o.id}
          onClick={() => onOrderTypeChange(o.id)}
        >
          {o.label}
        </Pill>
      ))}
    </div>
  ) : null;

  const paymentPillsBlock = showPaymentStatus ? (
    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
      {paymentOptions.map((p) => (
        <Pill
          key={p.id}
          active={value.paymentStatus === p.id}
          onClick={() => onPaymentStatusChange(p.id)}
        >
          {p.label}
        </Pill>
      ))}
    </div>
  ) : null;

  const exportButton = (
    <div
      style={{
        display: "inline-flex",
        alignItems: "stretch",
        background: "var(--bg-modal)",
        borderRadius: 6,
        overflow: "hidden",
      }}
    >
      <button
        type="button"
        disabled={isExporting}
        onClick={() => onExport(exportDefaultFormat)}
        title={`Export as ${exportDefaultFormat.toUpperCase()}`}
        style={{
          height: 32,
          padding: "0 14px",
          background: "transparent",
          color: "var(--fg-white)",
          border: "none",
          fontSize: 13,
          fontWeight: 500,
          cursor: isExporting ? "wait" : "pointer",
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
        }}
      >
        {isExporting ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <Download size={14} aria-hidden />
        )}
        {isExporting ? "Exporting…" : exportLabel}
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            disabled={isExporting}
            aria-label="Choose export format"
            style={{
              height: 32,
              width: 28,
              background: "transparent",
              color: "var(--fg-white)",
              border: "none",
              borderLeft: "1px solid rgba(255,255,255,0.07)",
              cursor: isExporting ? "wait" : "pointer",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <ChevronDown size={14} aria-hidden />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-48">
          <DropdownMenuItem
            onClick={() => {
              onExportDefaultFormatChange?.("csv");
              onExport("csv");
            }}
          >
            <FileSpreadsheet className="mr-2 h-4 w-4" />
            Export as CSV
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => {
              onExportDefaultFormatChange?.("pdf");
              onExport("pdf");
            }}
          >
            <FileText className="mr-2 h-4 w-4" />
            Export as PDF Report
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );

  return (
    <div>
      <div
        style={{
          background: "var(--bg-card)",
          borderRadius: 8,
          padding: "12px 20px",
          display: "flex",
          flexDirection: "column",
          gap: 10,
        }}
      >
        {/* Row 1: date pills | order type pills | (right) Export */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            flexWrap: "wrap",
          }}
        >
          {datePillsBlock}
          {showDividerBeforeOrderType ? <Divider /> : null}
          {orderTypePillsBlock}
          <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 8 }}>
            {exportButton}
          </div>
        </div>

        {/* Row 2: payment pills (only when shown) */}
        {paymentPillsBlock ? (
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            {paymentPillsBlock}
          </div>
        ) : null}
      </div>

      {/* Below the card: refresh button + last-updated + date caption */}
      <div
        style={{
          marginTop: 8,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <button
            type="button"
            onClick={onRefresh}
            disabled={isRefreshing}
            title="Refresh data"
            aria-label="Refresh data"
            style={{
              height: 28,
              padding: "0 10px",
              background: "var(--bg-modal)",
              borderRadius: 6,
              border: "none",
              color: "var(--fg-white)",
              cursor: isRefreshing ? "wait" : "pointer",
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              fontSize: 12,
              fontWeight: 500,
              transition: "filter 150ms ease",
            }}
          >
            <RefreshCw className={cn("h-3.5 w-3.5", isRefreshing ? "animate-spin" : "")} />
            Refresh
          </button>
          {lastUpdatedLabel ? (
            <span style={{ fontSize: 11, color: "var(--fg-muted)" }}>Updated: {lastUpdatedLabel}</span>
          ) : null}
          {cacheExpiredHint ? (
            <span style={{ fontSize: 11, color: "var(--fg-yellow)" }}>Cache expired — refreshing…</span>
          ) : null}
        </div>
        <p style={{ fontSize: 11, color: "var(--fg-muted)", margin: 0 }}>
          Showing data from {formatCaption(value.dateFrom)} to {formatCaption(value.dateTo)}
        </p>
      </div>
    </div>
  );
};
