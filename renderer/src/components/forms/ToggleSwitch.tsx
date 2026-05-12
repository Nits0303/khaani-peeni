import { Label } from "@renderer/components/ui/label";
import { cn } from "@renderer/lib/utils";

export interface ToggleSwitchProps {
  id: string;
  /** When omitted, only the switch is shown (use `ariaLabel`). */
  label?: string;
  ariaLabel?: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
}

export const ToggleSwitch = ({
  id,
  label,
  ariaLabel,
  checked,
  onCheckedChange,
  disabled,
}: ToggleSwitchProps): JSX.Element => {
  const a11y = ariaLabel ?? label ?? "Toggle";
  return (
    <div className="flex items-center gap-3">
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={a11y}
        disabled={disabled}
        onClick={() => onCheckedChange(!checked)}
        className={cn(
          "relative h-7 w-12 shrink-0 rounded-full border border-bg-modal transition-colors",
          checked ? "bg-[#e6e4dc]" : "bg-bg-modal",
          disabled && "cursor-not-allowed opacity-50"
        )}
      >
        <span
          className={cn(
            "absolute left-0.5 top-0.5 h-5 w-5 rounded-full transition-transform",
            checked ? "bg-fg-green translate-x-5" : "bg-[#e6e4dc]"
          )}
        />
      </button>
      {label ? (
        <Label htmlFor={id} className="cursor-pointer text-fg-white">
          {label}
        </Label>
      ) : null}
    </div>
  );
};
