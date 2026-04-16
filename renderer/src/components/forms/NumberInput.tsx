import * as React from "react";
import { Label } from "@renderer/components/ui/label";
import { Input } from "@renderer/components/ui/input";
import { cn } from "@renderer/lib/utils";

export interface NumberInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "id" | "type"> {
  id: string;
  label: string;
  error?: string;
  helperText?: string;
  /** When true, allows decimal steps (e.g. currency display units). */
  allowDecimal?: boolean;
  /** Renders inside the field on the left (e.g. currency symbol). */
  leadingAddon?: React.ReactNode;
  /** Renders inside the field on the right (e.g. %). */
  trailingAddon?: React.ReactNode;
}

const spinHidden =
  "[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none";

export const NumberInput = React.forwardRef<HTMLInputElement, NumberInputProps>(
  ({ id, label, error, helperText, allowDecimal, min, max, leadingAddon, trailingAddon, className, ...props }, ref) => {
    const inputCore = (
      <Input
        id={id}
        ref={ref}
        type="number"
        step={allowDecimal ? "0.01" : "1"}
        min={min}
        max={max}
        aria-invalid={Boolean(error)}
        className={cn(
          spinHidden,
          "text-fg-white placeholder:text-fg-muted",
          leadingAddon || trailingAddon
            ? "h-10 min-w-0 flex-1 rounded-none border-0 bg-transparent px-3 py-2 shadow-none focus-visible:outline-none focus-visible:ring-0 focus-visible:ring-offset-0"
            : "w-full rounded-md border border-bg-modal bg-bg-card px-3 py-2 focus-visible:ring-2 focus-visible:ring-accent",
          className
        )}
        {...props}
      />
    );

    return (
      <div className="w-full space-y-1.5">
        <Label htmlFor={id} className="text-fg-white">
          {label}
        </Label>
        {leadingAddon || trailingAddon ? (
          <div
            className={cn(
              "flex min-h-10 overflow-hidden rounded-md border bg-bg-card transition-shadow",
              error ? "border-fg-red" : "border-bg-modal focus-within:ring-2 focus-within:ring-accent focus-within:ring-offset-0 focus-within:ring-offset-bg-page"
            )}
          >
            {leadingAddon ? (
              <span
                className="flex shrink-0 items-center border-r border-bg-modal bg-bg-modal/40 px-3 text-lg font-medium tabular-nums text-fg-white"
                aria-hidden
              >
                {leadingAddon}
              </span>
            ) : null}
            {inputCore}
            {trailingAddon ? (
              <span
                className="flex shrink-0 items-center border-l border-bg-modal bg-bg-modal/40 px-3 text-lg font-medium text-fg-muted"
                aria-hidden
              >
                {trailingAddon}
              </span>
            ) : null}
          </div>
        ) : (
          inputCore
        )}
        {error ? <p className="text-sm text-fg-red">{error}</p> : null}
        {!error && helperText ? <p className="text-sm text-fg-muted">{helperText}</p> : null}
      </div>
    );
  }
);
NumberInput.displayName = "NumberInput";
