import { useCallback } from "react";
import { useUIStore, type ToastAction } from "@renderer/stores/ui-store";

export const useToast = (): {
  showSuccess: (message: string) => void;
  showError: (message: string, options?: { persistent?: boolean; action?: ToastAction }) => void;
  showWarning: (message: string) => void;
  showInfo: (message: string) => void;
  showInfoPersistent: (message: string) => void;
} => {
  const addToast = useUIStore((s) => s.addToast);

  const showSuccess = useCallback((message: string) => addToast("success", message), [addToast]);
  const showError = useCallback(
    (message: string, options?: { persistent?: boolean; action?: ToastAction }) => addToast("error", message, options),
    [addToast]
  );
  const showWarning = useCallback((message: string) => addToast("warning", message), [addToast]);
  const showInfo = useCallback((message: string) => addToast("info", message), [addToast]);
  const showInfoPersistent = useCallback((message: string) => addToast("info", message, { persistent: true }), [addToast]);

  return { showSuccess, showError, showWarning, showInfo, showInfoPersistent };
};
