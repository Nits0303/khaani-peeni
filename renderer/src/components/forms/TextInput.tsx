import * as React from "react";
import { Label } from "@renderer/components/ui/label";
import { Input } from "@renderer/components/ui/input";
import { cn } from "@renderer/lib/utils";

export interface TextInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "id"> {
  id: string;
  label: string;
  error?: string;
  helperText?: string;
}

export const TextInput = React.forwardRef<HTMLInputElement, TextInputProps>(
  ({ id, label, error, helperText, className, ...props }, ref) => {
    return (
      <div className="w-full space-y-1.5">
        <Label htmlFor={id} className="text-fg-white">
          {label}
        </Label>
        <Input
          id={id}
          ref={ref}
          aria-invalid={Boolean(error)}
          className={cn("border-bg-modal bg-bg-card text-fg-white placeholder:text-fg-muted", className)}
          {...props}
        />
        {error ? <p className="text-sm text-fg-red">{error}</p> : null}
        {!error && helperText ? <p className="text-sm text-fg-muted">{helperText}</p> : null}
      </div>
    );
  }
);
TextInput.displayName = "TextInput";
