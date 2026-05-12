import * as React from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { DayPicker, type DayPickerProps } from "react-day-picker";
import { cn } from "@renderer/lib/utils";

/**
 * App-themed wrapper around react-day-picker v10.
 *
 * Visual styling lives in `index.css` under `.kp-calendar` so it's shared by
 * every date picker in the app (single / range / inline).
 */
export const Calendar = ({
  className,
  components,
  ...props
}: DayPickerProps): JSX.Element => {
  return (
    <DayPicker
      className={cn("kp-calendar", className)}
      showOutsideDays
      components={{
        Chevron: ({ orientation, ...rest }) =>
          orientation === "left" ? (
            <ChevronLeft className="h-4 w-4" {...rest} />
          ) : (
            <ChevronRight className="h-4 w-4" {...rest} />
          ),
        ...components,
      }}
      {...props}
    />
  );
};
