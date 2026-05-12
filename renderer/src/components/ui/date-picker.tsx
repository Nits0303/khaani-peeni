import * as React from "react";
import { Calendar as CalendarIcon, X } from "lucide-react";
import type { Matcher } from "react-day-picker";
import { Calendar } from "@renderer/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@renderer/components/ui/popover";
import { cn } from "@renderer/lib/utils";

/* ------------------------------------------------------------------ *
 * Helpers                                                              *
 * ------------------------------------------------------------------ */

/** Parse a `YYYY-MM-DD` string into a Date at local midnight, or undefined. */
export const parseIsoDate = (iso: string | null | undefined): Date | undefined => {
  if (!iso) return undefined;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!year || !month || !day) return undefined;
  return new Date(year, month - 1, day);
};

/** Format a Date as `YYYY-MM-DD` using local fields. */
export const formatIsoDate = (date: Date | null | undefined): string => {
  if (!date) return "";
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
};

/** Pretty display label for a date (e.g. "12 May 2026"). */
export const formatDisplayDate = (date: Date | null | undefined): string => {
  if (!date) return "";
  return date.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
};

const TRIGGER_BASE =
  "flex h-10 w-full items-center gap-2 rounded-md border border-bg-modal bg-bg-modal px-3 py-2 text-left text-sm text-fg-white transition-colors hover:border-accent focus-visible:outline-none focus-visible:border-accent disabled:cursor-not-allowed disabled:opacity-50";

/* ------------------------------------------------------------------ *
 * DatePicker (single)                                                  *
 * ------------------------------------------------------------------ */

export interface DatePickerProps {
  /** ISO `YYYY-MM-DD` string. */
  value: string;
  onChange: (next: string) => void;
  min?: string;
  max?: string;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
  id?: string;
  name?: string;
  /** Show a small X button to clear the selection. */
  clearable?: boolean;
  /** Width override (e.g. "180px") — defaults to full width of parent. */
  width?: number | string;
  /** `start` (default), `center`, `end` — Radix Popover align. */
  align?: "start" | "center" | "end";
  /**
   * Earliest month visible in the year dropdown. Defaults to 1 year before
   * today. Pass a wider range for historic pickers (birthdays, anniversaries).
   */
  startMonth?: Date;
  /** Latest month visible in the year dropdown. Defaults to 1 year after today. */
  endMonth?: Date;
}

/** Default month bounds: 1 year before / 1 year after today. */
const defaultStartMonth = (): Date => new Date(new Date().getFullYear() - 1, 0, 1);
const defaultEndMonth = (): Date => new Date(new Date().getFullYear() + 1, 11, 1);

export const DatePicker = ({
  value,
  onChange,
  min,
  max,
  disabled,
  placeholder = "Select date",
  className,
  id,
  name,
  clearable,
  width,
  align = "start",
  startMonth,
  endMonth,
}: DatePickerProps): JSX.Element => {
  const [open, setOpen] = React.useState(false);
  const selected = parseIsoDate(value);
  const minDate = parseIsoDate(min);
  const maxDate = parseIsoDate(max);

  const disabledMatchers = React.useMemo<Matcher[]>(() => {
    const list: Matcher[] = [];
    if (minDate) list.push({ before: minDate });
    if (maxDate) list.push({ after: maxDate });
    return list;
  }, [minDate, maxDate]);

  const resolvedStartMonth = startMonth ?? minDate ?? defaultStartMonth();
  const resolvedEndMonth = endMonth ?? maxDate ?? defaultEndMonth();

  return (
    <div style={{ width: width ?? "100%" }} className={cn("relative inline-block", className)}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            id={id}
            name={name}
            disabled={disabled}
            className={cn(TRIGGER_BASE, !selected && "text-fg-muted")}
          >
            <CalendarIcon className="h-4 w-4 shrink-0" style={{ color: "var(--fg-muted)" }} />
            <span className="flex-1 truncate">
              {selected ? formatDisplayDate(selected) : placeholder}
            </span>
            {clearable && selected && !disabled ? (
              <span
                role="button"
                tabIndex={-1}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onChange("");
                }}
                className="ml-1 flex h-5 w-5 items-center justify-center rounded-full text-fg-muted hover:bg-bg-card hover:text-fg-white"
                aria-label="Clear date"
              >
                <X className="h-3 w-3" />
              </span>
            ) : null}
          </button>
        </PopoverTrigger>
        <PopoverContent align={align} className="w-auto p-2">
          <Calendar
            mode="single"
            selected={selected}
            onSelect={(date) => {
              onChange(formatIsoDate(date ?? null));
              if (date) setOpen(false);
            }}
            defaultMonth={selected ?? minDate ?? new Date()}
            disabled={disabledMatchers.length > 0 ? disabledMatchers : undefined}
            captionLayout="dropdown"
            startMonth={resolvedStartMonth}
            endMonth={resolvedEndMonth}
          />
        </PopoverContent>
      </Popover>
    </div>
  );
};

/* ------------------------------------------------------------------ *
 * DateRangePicker                                                      *
 * ------------------------------------------------------------------ */

export interface DateRange {
  from: string;
  to: string;
}

export interface DateRangePickerProps {
  value: DateRange;
  onChange: (next: DateRange) => void;
  min?: string;
  max?: string;
  /** Maximum number of days the range is allowed to span (inclusive). */
  maxDays?: number;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
  id?: string;
  numberOfMonths?: number;
  align?: "start" | "center" | "end";
  width?: number | string;
  /** Earliest month in the year dropdown. Defaults to 1 year before today. */
  startMonth?: Date;
  /** Latest month in the year dropdown. Defaults to 1 year after today. */
  endMonth?: Date;
}

export const DateRangePicker = ({
  value,
  onChange,
  min,
  max,
  maxDays,
  disabled,
  placeholder = "Select date range",
  className,
  id,
  numberOfMonths = 2,
  align = "start",
  width,
  startMonth,
  endMonth,
}: DateRangePickerProps): JSX.Element => {
  const [open, setOpen] = React.useState(false);
  const [draft, setDraft] = React.useState<{ from?: Date; to?: Date }>({
    from: parseIsoDate(value.from),
    to: parseIsoDate(value.to),
  });
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!open) {
      setDraft({ from: parseIsoDate(value.from), to: parseIsoDate(value.to) });
      setError(null);
    }
  }, [open, value.from, value.to]);

  const minDate = parseIsoDate(min);
  const maxDate = parseIsoDate(max);

  const disabledMatchers = React.useMemo<Matcher[]>(() => {
    const list: Matcher[] = [];
    if (minDate) list.push({ before: minDate });
    if (maxDate) list.push({ after: maxDate });
    return list;
  }, [minDate, maxDate]);

  const resolvedStartMonth = startMonth ?? minDate ?? defaultStartMonth();
  const resolvedEndMonth = endMonth ?? maxDate ?? defaultEndMonth();

  const triggerLabel = React.useMemo(() => {
    const from = parseIsoDate(value.from);
    const to = parseIsoDate(value.to);
    if (from && to) return `${formatDisplayDate(from)} – ${formatDisplayDate(to)}`;
    if (from) return `${formatDisplayDate(from)} – …`;
    return placeholder;
  }, [value.from, value.to, placeholder]);

  const canApply = Boolean(draft.from && draft.to && !error);

  const handleApply = (): void => {
    if (!draft.from || !draft.to) return;
    onChange({ from: formatIsoDate(draft.from), to: formatIsoDate(draft.to) });
    setOpen(false);
  };

  const handleClear = (): void => {
    setDraft({ from: undefined, to: undefined });
    setError(null);
  };

  const onSelectRange = (range: { from?: Date; to?: Date } | undefined): void => {
    const next = range ?? {};
    if (next.from && next.to && maxDays) {
      const diffMs = next.to.getTime() - next.from.getTime();
      const days = Math.floor(diffMs / (1000 * 60 * 60 * 24)) + 1;
      if (days > maxDays) {
        setError(`Range can be at most ${maxDays} days.`);
        setDraft(next);
        return;
      }
    }
    setError(null);
    setDraft(next);
  };

  return (
    <div style={{ width: width ?? "100%" }} className={cn("relative inline-block", className)}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            id={id}
            disabled={disabled}
            className={cn(TRIGGER_BASE, !(value.from || value.to) && "text-fg-muted")}
          >
            <CalendarIcon className="h-4 w-4 shrink-0" style={{ color: "var(--fg-muted)" }} />
            <span className="flex-1 truncate">{triggerLabel}</span>
          </button>
        </PopoverTrigger>
        <PopoverContent align={align} className="w-auto p-3">
          <Calendar
            mode="range"
            numberOfMonths={numberOfMonths}
            selected={draft as never}
            onSelect={onSelectRange as never}
            defaultMonth={draft.from ?? minDate ?? new Date()}
            disabled={disabledMatchers.length > 0 ? disabledMatchers : undefined}
            captionLayout="dropdown"
            startMonth={resolvedStartMonth}
            endMonth={resolvedEndMonth}
          />
          {error ? (
            <div
              style={{
                marginTop: 8,
                fontSize: 11,
                color: "var(--fg-red)",
                textAlign: "center",
              }}
            >
              {error}
            </div>
          ) : null}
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
              onClick={handleClear}
              style={{
                background: "transparent",
                border: "none",
                color: "var(--fg-muted)",
                fontSize: 12,
                cursor: "pointer",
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
              onClick={handleApply}
              disabled={!canApply}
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
    </div>
  );
};

/* ------------------------------------------------------------------ *
 * DateTimePicker (date + HH:MM)                                        *
 * ------------------------------------------------------------------ */

const TIME_INPUT_CLASS =
  "h-10 rounded-md border border-bg-modal bg-bg-modal px-3 py-2 text-sm text-fg-white transition-colors hover:border-accent focus-visible:outline-none focus-visible:border-accent disabled:cursor-not-allowed disabled:opacity-50";

/** Split a `YYYY-MM-DDTHH:MM` (or with seconds) string into parts. */
const splitDateTimeLocal = (iso: string | null | undefined): { date: string; time: string } => {
  if (!iso) return { date: "", time: "" };
  const [datePart, timePart] = iso.split("T");
  return {
    date: datePart ?? "",
    time: timePart ? timePart.slice(0, 5) : "",
  };
};

const joinDateTimeLocal = (date: string, time: string): string => {
  if (!date) return "";
  return `${date}T${time || "00:00"}`;
};

export interface DateTimePickerProps {
  /** ISO `YYYY-MM-DDTHH:MM` string (datetime-local style). */
  value: string;
  onChange: (next: string) => void;
  min?: string;
  max?: string;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
  id?: string;
  align?: "start" | "center" | "end";
  startMonth?: Date;
  endMonth?: Date;
}

export const DateTimePicker = ({
  value,
  onChange,
  min,
  max,
  disabled,
  placeholder,
  className,
  id,
  align = "start",
  startMonth,
  endMonth,
}: DateTimePickerProps): JSX.Element => {
  const { date, time } = splitDateTimeLocal(value);
  const [pendingTime, setPendingTime] = React.useState(time);
  const minParts = splitDateTimeLocal(min);
  const maxParts = splitDateTimeLocal(max);

  React.useEffect(() => {
    setPendingTime(time);
  }, [time]);

  const updateDate = (nextDate: string): void => {
    onChange(joinDateTimeLocal(nextDate, pendingTime || time || "00:00"));
  };

  const updateTime = (nextTime: string): void => {
    setPendingTime(nextTime);
    if (!date) return;
    onChange(joinDateTimeLocal(date, nextTime));
  };

  return (
    <div className={cn("flex items-stretch gap-2", className)}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <DatePicker
          id={id}
          value={date}
          onChange={updateDate}
          min={minParts.date || undefined}
          max={maxParts.date || undefined}
          disabled={disabled}
          placeholder={placeholder ?? "Select date"}
          align={align}
          startMonth={startMonth}
          endMonth={endMonth}
        />
      </div>
      <input
        type="time"
        value={pendingTime}
        disabled={disabled}
        onChange={(event) => updateTime(event.target.value)}
        className={TIME_INPUT_CLASS}
        style={{ width: 110, colorScheme: "dark" }}
      />
    </div>
  );
};
