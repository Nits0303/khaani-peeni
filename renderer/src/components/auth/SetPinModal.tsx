import { useState } from "react";
import { Loader2, X } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { Label } from "@renderer/components/ui/label";
import { ApiError, apiGet, apiPost } from "@renderer/lib/api";
import type { SetupStatusPayload } from "@renderer/stores/bootstrap-store";
import { useBootstrapStore } from "@renderer/stores/bootstrap-store";
import { useAuthStore } from "@renderer/stores/auth-store";

const PIN_REGEX = /^\d{4,6}$/;

interface SetPinModalProps {
  open: boolean;
  onClose: () => void;
}

export const SetPinModal = ({ open, onClose }: SetPinModalProps): JSX.Element | null => {
  const token = useAuthStore((s) => s.token);
  const [currentPassword, setCurrentPassword] = useState("");
  const [pin, setPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  if (!open) {
    return null;
  }

  const reset = (): void => {
    setCurrentPassword("");
    setPin("");
    setConfirmPin("");
    setError(null);
    setSuccess(null);
  };

  const handleClose = (): void => {
    reset();
    onClose();
  };

  const onSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    if (!token) {
      setError("You must be signed in.");
      return;
    }
    if (!PIN_REGEX.test(pin)) {
      setError("PIN must be 4 to 6 digits.");
      return;
    }
    if (pin !== confirmPin) {
      setError("PIN and confirmation do not match.");
      return;
    }
    setSaving(true);
    try {
      await apiPost<{ ok: boolean }>(
        "/api/auth/set-pin",
        { current_password: currentPassword, pin, confirm_pin: confirmPin },
        token
      );
      try {
        const status = await apiGet<SetupStatusPayload>("/api/setup/status", token);
        useBootstrapStore.getState().applySetupStatus(status);
      } catch {
        /* PIN list refresh is best-effort */
      }
      setSuccess("PIN saved. You can use PIN login on the sign-in screen.");
      setCurrentPassword("");
      setPin("");
      setConfirmPin("");
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code === "INVALID_PASSWORD") {
          setError(err.message);
        } else {
          setError(err.message);
        }
      } else {
        setError("Something went wrong. Please try again.");
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-4" role="dialog" aria-modal="true">
      <div className="relative w-full max-w-md rounded-xl border border-bg-modal bg-bg-card p-6 shadow-xl">
        <button
          type="button"
          className="absolute right-3 top-3 rounded p-1 text-fg-muted hover:bg-bg-modal hover:text-fg-white"
          onClick={handleClose}
          aria-label="Close"
        >
          <X className="h-5 w-5" />
        </button>
        <h3 className="pr-8 text-lg font-semibold text-fg-yellow">Quick login PIN</h3>
        <p className="mt-1 text-sm text-fg-muted">
          Set a 4–6 digit PIN for fast sign-in on this screen. Re-enter your account password to confirm it is you.
        </p>
        <form onSubmit={(e) => void onSubmit(e)} className="mt-4 space-y-4">
          <div className="space-y-2">
            <Label htmlFor="set-pin-password">Current password</Label>
            <Input
              id="set-pin-password"
              type="password"
              autoComplete="current-password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="set-pin-new">New PIN (4–6 digits)</Label>
            <Input
              id="set-pin-new"
              inputMode="numeric"
              pattern="\d*"
              maxLength={6}
              autoComplete="off"
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="set-pin-confirm">Confirm PIN</Label>
            <Input
              id="set-pin-confirm"
              inputMode="numeric"
              pattern="\d*"
              maxLength={6}
              autoComplete="off"
              value={confirmPin}
              onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
            />
          </div>
          {error && <p className="text-sm text-fg-red">{error}</p>}
          {success && <p className="text-sm text-fg-green">{success}</p>}
          <div className="flex gap-2 pt-2">
            <Button type="button" variant="secondary" className="flex-1" onClick={handleClose}>
              Close
            </Button>
            <Button type="submit" className="flex-1 gap-2" disabled={saving}>
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              Save PIN
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
};
