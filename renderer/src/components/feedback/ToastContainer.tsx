import { AlertTriangle, CheckCircle2, Info, X, XCircle } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/utils";
import { useUIStore, type ToastItem, type ToastType } from "@renderer/stores/ui-store";

const borderForType = (type: ToastType): string => {
  switch (type) {
    case "success":
      return "border-l-fg-green";
    case "error":
      return "border-l-fg-red";
    case "warning":
      return "border-l-fg-yellow";
    case "info":
      return "border-l-fg-blue";
    default:
      return "border-l-fg-muted";
  }
};

const Icon = ({ type }: { type: ToastType }): JSX.Element => {
  const cls = "h-5 w-5 shrink-0";
  switch (type) {
    case "success":
      return <CheckCircle2 className={cn(cls, "text-fg-green")} aria-hidden />;
    case "error":
      return <XCircle className={cn(cls, "text-fg-red")} aria-hidden />;
    case "warning":
      return <AlertTriangle className={cn(cls, "text-fg-yellow")} aria-hidden />;
    case "info":
      return <Info className={cn(cls, "text-fg-blue")} aria-hidden />;
    default:
      return <Info className={cls} aria-hidden />;
  }
};

const ToastRow = ({ toast }: { toast: ToastItem }): JSX.Element => {
  const removeToast = useUIStore((s) => s.removeToast);
  const dismiss = (): void => removeToast(toast.id);
  return (
    <div
      role="status"
      className={cn(
        "flex max-w-sm flex-col gap-2 rounded-md border border-bg-modal border-l-4 bg-bg-card px-3 py-3 shadow-lg",
        borderForType(toast.type)
      )}
    >
      <div className="flex items-start gap-3">
        <Icon type={toast.type} />
        <p className="flex-1 pt-0.5 text-sm text-fg-white">{toast.message}</p>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-8 w-8 shrink-0 text-fg-muted hover:text-fg-white"
          aria-label="Dismiss notification"
          onClick={dismiss}
        >
          <X className="h-4 w-4" />
        </Button>
      </div>
      {toast.action ? (
        <div className="flex justify-end pl-8">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="text-fg-white"
            onClick={() => toast.action?.onClick(dismiss)}
          >
            {toast.action.label}
          </Button>
        </div>
      ) : null}
    </div>
  );
};

export const ToastContainer = (): JSX.Element => {
  const toasts = useUIStore((s) => s.toasts);
  if (toasts.length === 0) {
    return <></>;
  }
  return (
    <div className="pointer-events-none fixed right-4 top-4 z-[200] flex flex-col gap-2">
      {toasts.map((t) => (
        <div key={t.id} className="pointer-events-auto">
          <ToastRow toast={t} />
        </div>
      ))}
    </div>
  );
};
