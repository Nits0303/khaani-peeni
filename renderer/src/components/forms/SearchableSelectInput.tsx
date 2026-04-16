import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Label } from "@renderer/components/ui/label";
import { Input } from "@renderer/components/ui/input";
import { cn } from "@renderer/lib/utils";

export interface SearchableSelectInputProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly string[];
  placeholder?: string;
  error?: string;
  helperText?: string;
  disabled?: boolean;
}

export const SearchableSelectInput = ({
  id,
  label,
  value,
  onChange,
  options,
  placeholder = "Search…",
  error,
  helperText,
  disabled,
}: SearchableSelectInputProps): JSX.Element => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onDoc = (e: MouseEvent): void => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
        setQuery("");
      }
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  const selectedLabel = value || "";

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return [...options];
    }
    return options.filter((o) => o.toLowerCase().includes(q));
  }, [options, query]);

  return (
    <div ref={rootRef} className="relative w-full space-y-1.5">
      <Label htmlFor={`${id}-trigger`} className="text-fg-white">
        {label}
      </Label>
      <button
        id={`${id}-trigger`}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          if (!disabled) {
            setOpen((o) => !o);
            setQuery("");
          }
        }}
        className={cn(
          "flex h-10 w-full items-center justify-between rounded-md border border-bg-modal bg-bg-card px-3 text-left text-sm focus:outline-none focus:ring-2 focus:ring-accent disabled:cursor-not-allowed disabled:opacity-50",
          selectedLabel ? "text-fg-white" : "text-fg-muted"
        )}
      >
        <span className="truncate">{selectedLabel || "Select timezone"}</span>
        <ChevronDown className="h-4 w-4 shrink-0 text-fg-muted" />
      </button>
      {open ? (
        <div className="absolute left-0 right-0 top-full z-[90] mt-1 rounded-md border border-bg-modal bg-bg-card p-2 shadow-lg">
          <Input
            id={id}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={placeholder}
            className="mb-2 border-bg-modal bg-bg-page text-sm text-fg-white"
            autoFocus
          />
          <ul role="listbox" className="max-h-48 overflow-y-auto text-sm">
            {filtered.length === 0 ? (
              <li className="px-2 py-2 text-fg-muted">No matches</li>
            ) : (
              filtered.map((opt) => (
                <li key={opt}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={opt === value}
                    className={cn(
                      "w-full rounded px-2 py-2 text-left text-fg-white hover:bg-bg-modal",
                      opt === value && "bg-bg-modal text-accent"
                    )}
                    onClick={() => {
                      onChange(opt);
                      setOpen(false);
                      setQuery("");
                    }}
                  >
                    {opt}
                  </button>
                </li>
              ))
            )}
          </ul>
        </div>
      ) : null}
      {error ? <p className="text-sm text-fg-red">{error}</p> : null}
      {!error && helperText ? <p className="text-sm text-fg-muted">{helperText}</p> : null}
    </div>
  );
};
