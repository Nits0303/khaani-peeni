import * as Select from "@radix-ui/react-select";
import { ChevronDown } from "lucide-react";
import { Label } from "@renderer/components/ui/label";
import { cn } from "@renderer/lib/utils";

export interface SelectOption {
  value: string;
  label: string;
}

export interface SelectInputProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly SelectOption[];
  placeholder?: string;
  error?: string;
  helperText?: string;
  disabled?: boolean;
}

export const SelectInput = ({
  id,
  label,
  value,
  onChange,
  options,
  placeholder = "Select…",
  error,
  helperText,
  disabled,
}: SelectInputProps): JSX.Element => {
  return (
    <div className="w-full space-y-1.5">
      <Label htmlFor={id} className="text-fg-white">
        {label}
      </Label>
      <Select.Root
        value={value === "" ? undefined : value}
        onValueChange={onChange}
        disabled={disabled}
      >
        <Select.Trigger
          id={id}
          aria-invalid={Boolean(error)}
          className={cn(
            "flex h-10 w-full items-center justify-between rounded-md border border-bg-modal bg-bg-card px-3 text-left text-sm text-fg-white focus:outline-none focus:ring-2 focus:ring-accent disabled:cursor-not-allowed disabled:opacity-50",
            !value && "text-fg-muted"
          )}
        >
          <Select.Value placeholder={placeholder} />
          <Select.Icon>
            <ChevronDown className="h-4 w-4 text-fg-muted" />
          </Select.Icon>
        </Select.Trigger>
        <Select.Portal>
          <Select.Content
            position="popper"
            className="z-[200] max-h-60 min-w-[var(--radix-select-trigger-width)] overflow-y-auto rounded-md border border-bg-modal bg-bg-card py-1 shadow-lg"
            sideOffset={4}
          >
            <Select.Viewport className="p-1">
              {options.map((opt) => (
                <Select.Item
                  key={opt.value}
                  value={opt.value}
                  className="relative flex cursor-pointer select-none rounded px-3 py-2 text-sm text-fg-white outline-none data-[highlighted]:bg-bg-modal data-[state=checked]:text-accent"
                >
                  <Select.ItemText>{opt.label}</Select.ItemText>
                </Select.Item>
              ))}
            </Select.Viewport>
          </Select.Content>
        </Select.Portal>
      </Select.Root>
      {error ? <p className="text-sm text-fg-red">{error}</p> : null}
      {!error && helperText ? <p className="text-sm text-fg-muted">{helperText}</p> : null}
    </div>
  );
};
