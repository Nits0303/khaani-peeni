import type { ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/utils";

export interface ConfirmationModalProps {
  open: boolean;
  title: string;
  description: string;
  warning?: string;
  /** Optional extra content (e.g. text fields) between description and buttons. */
  extra?: ReactNode;
  destructive?: boolean;
  confirmDisabled?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export const ConfirmationModal = ({
  open,
  title,
  description,
  warning,
  extra,
  destructive,
  confirmDisabled,
  onCancel,
  onConfirm,
}: ConfirmationModalProps): JSX.Element => {
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(o) => {
        if (!o) {
          onCancel();
        }
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay forceMount className="app-modal-overlay fixed inset-0 z-[70] bg-bg-modal/60" />
        <Dialog.Content
          forceMount
          className="app-modal-content fixed left-1/2 top-1/2 z-[80] w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-line bg-bg-modal p-6 shadow-sm focus:outline-none"
        >
          <Dialog.Title className="text-lg font-semibold text-fg-white">{title}</Dialog.Title>
          <p className="mt-2 text-sm text-fg-muted">{description}</p>
          {warning ? <p className="mt-3 text-sm text-fg-yellow">{warning}</p> : null}
          {extra ? <div className="mt-4">{extra}</div> : null}
          <div className="mt-6 flex gap-3">
            <Button type="button" variant="secondary" className="flex-1" onClick={onCancel}>
              Cancel
            </Button>
            <Button
              type="button"
              className={cn("flex-1", destructive && "bg-fg-red hover:brightness-110")}
              disabled={confirmDisabled}
              onClick={onConfirm}
            >
              Confirm
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
