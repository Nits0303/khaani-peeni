import * as Dialog from "@radix-ui/react-dialog";
import { Button } from "@renderer/components/ui/button";

export interface InfoModalProps {
  open: boolean;
  title: string;
  message: string;
  onClose: () => void;
  /** Button label (default "OK"). */
  closeLabel?: string;
}

export const InfoModal = ({ open, title, message, onClose, closeLabel = "OK" }: InfoModalProps): JSX.Element => {
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(o) => {
        if (!o) {
          onClose();
        }
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-xl focus:outline-none">
          <Dialog.Title className="text-lg font-semibold text-fg-white">{title}</Dialog.Title>
          <p className="mt-2 text-sm text-fg-muted">{message}</p>
          <div className="mt-6 flex justify-end">
            <Button type="button" className="min-w-[96px]" onClick={onClose}>
              {closeLabel}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
