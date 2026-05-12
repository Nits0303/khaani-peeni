import { useEffect, useRef, useState } from "react";
import { Loader2, Search } from "lucide-react";
import { apiGet } from "@renderer/lib/api";
import { cn } from "@renderer/lib/utils";
import { useSettingsStore } from "@renderer/stores/settings-store";
import { formatMoney } from "@renderer/lib/format-money";

/** Public-facing shape of a matched customer record. */
export interface CustomerSearchAutocompleteHit {
  id: number;
  name: string;
  phone: string | null;
  email?: string | null;
  total_spend: number;
  visit_count: number;
}

interface RawCustomer {
  id: number;
  name: string;
  phone: string | null;
  email?: string | null;
  total_spend: number;
  visit_count: number;
}

interface Props {
  token: string | null;
  onSelect: (customer: CustomerSearchAutocompleteHit) => void;
  /** Placeholder shown in the input. */
  placeholder?: string;
  /** Optional className for the wrapper. */
  className?: string;
  /** Optional className for the input element. */
  inputClassName?: string;
  /** Optional className for the result dropdown. */
  dropdownClassName?: string;
  /**
   * Minimum query length before any request fires. Defaults to 2 so we don't
   * hammer `/api/customers` on every single keystroke.
   */
  minQueryLength?: number;
  /** Debounce window before issuing a search. Defaults to 250 ms. */
  debounceMs?: number;
}

/**
 * Drop-in customer-search input with a live dropdown of matches.
 *
 * Mirrors the customer search dropdown used in the order-creation modal so
 * reservations / banquet bookings can offer the same "search by name → pick"
 * UX as a regular dine-in order capture.
 */
export const CustomerSearchAutocomplete = ({
  token,
  onSelect,
  placeholder = "Search customer by name or phone…",
  className,
  inputClassName,
  dropdownClassName,
  minQueryLength = 2,
  debounceMs = 250,
}: Props): JSX.Element => {
  const currencySymbol = useSettingsStore((s) => s.outlet.currencySymbol ?? "₹");

  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<CustomerSearchAutocompleteHit[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [searchedQuery, setSearchedQuery] = useState("");

  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const trimmed = query.trim();
    if (!token || trimmed.length < minQueryLength) {
      setHits([]);
      setSearchedQuery("");
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const t = window.setTimeout(() => {
      void (async () => {
        try {
          const res = await apiGet<{ customers: RawCustomer[] }>(
            `/api/customers?search=${encodeURIComponent(trimmed)}&limit=8&page=1&status=active`,
            token
          );
          if (cancelled) return;
          const list = (res.customers ?? []).map((c) => ({
            id: c.id,
            name: c.name,
            phone: c.phone,
            email: c.email ?? null,
            total_spend: c.total_spend,
            visit_count: c.visit_count,
          }));
          setHits(list);
          setSearchedQuery(trimmed);
        } catch {
          if (!cancelled) {
            setHits([]);
            setSearchedQuery(trimmed);
          }
        } finally {
          if (!cancelled) setLoading(false);
        }
      })();
    }, debounceMs);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [query, token, minQueryLength, debounceMs]);

  // Close the dropdown on outside click. Keep it open when interacting inside.
  useEffect(() => {
    if (!open) return;
    const onClick = (event: MouseEvent): void => {
      if (!wrapRef.current) return;
      if (!wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [open]);

  const showDropdown =
    open && query.trim().length >= minQueryLength && (loading || hits.length > 0 || searchedQuery.length > 0);

  return (
    <div ref={wrapRef} className={cn("relative", className)}>
      <div className="relative">
        <Search
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4"
          style={{ color: "var(--fg-muted)" }}
        />
        <input
          type="text"
          value={query}
          placeholder={placeholder}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          className={cn(
            "h-10 w-full rounded-md border border-bg-modal bg-bg-card pl-9 pr-9 text-sm text-fg-white placeholder:text-fg-muted focus-visible:outline-none focus-visible:border-accent",
            inputClassName
          )}
        />
        {loading ? (
          <Loader2
            className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 animate-spin"
            style={{ color: "var(--fg-muted)" }}
          />
        ) : null}
      </div>

      {showDropdown ? (
        <div
          className={cn(
            "absolute left-0 right-0 top-[calc(100%+4px)] z-[80] max-h-64 overflow-y-auto rounded-md border border-bg-modal bg-bg-modal shadow-[0_12px_36px_rgba(0,0,0,0.18)]",
            dropdownClassName
          )}
          role="listbox"
        >
          {hits.length === 0 ? (
            <div className="px-3 py-2 text-xs text-fg-muted">
              {loading ? "Searching…" : "No customers match. Continue typing or fill the form to create a new profile."}
            </div>
          ) : (
            <ul className="divide-y divide-bg-modal/70">
              {hits.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    role="option"
                    className="flex w-full flex-col items-start gap-0.5 px-3 py-2 text-left transition-colors hover:bg-bg-modal/60"
                    onClick={() => {
                      onSelect(c);
                      setOpen(false);
                      setQuery("");
                      setHits([]);
                      setSearchedQuery("");
                    }}
                  >
                    <span className="text-sm font-medium text-fg-white">{c.name}</span>
                    <span className="text-xs text-fg-muted">
                      {c.phone ?? "No phone"} · {formatMoney(currencySymbol, c.total_spend)} ·{" "}
                      {c.visit_count} {c.visit_count === 1 ? "visit" : "visits"}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
};
