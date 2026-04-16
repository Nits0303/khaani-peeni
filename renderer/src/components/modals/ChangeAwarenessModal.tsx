import { ConfirmationModal } from "./ConfirmationModal";

const STANDARD_WARNING =
  "This change will apply only to future transactions and records. All existing data will remain unchanged.";

export interface ChangeAwarenessModalProps {
  open: boolean;
  title: string;
  description?: string;
  onCancel: () => void;
  onConfirm: () => void;
  confirmDisabled?: boolean;
}

export const ChangeAwarenessModal = ({
  open,
  title,
  description = "You are about to save changes to system configuration.",
  onCancel,
  onConfirm,
  confirmDisabled,
}: ChangeAwarenessModalProps): JSX.Element => {
  return (
    <ConfirmationModal
      open={open}
      title={title}
      description={description}
      warning={STANDARD_WARNING}
      destructive={false}
      confirmDisabled={confirmDisabled}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
};
