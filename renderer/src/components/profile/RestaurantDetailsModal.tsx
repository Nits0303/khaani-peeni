import { useEffect, useState } from "react";
import { Loader2, X } from "lucide-react";
import { useOutletLogoBlobUrl } from "@renderer/hooks/use-outlet-logo-blob";
import { ApiError, apiDelete, apiGet, apiPostForm, apiPut } from "@renderer/lib/api";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { Label } from "@renderer/components/ui/label";
import { useSettingsStore } from "@renderer/stores/settings-store";
import { useUIStore } from "@renderer/stores/ui-store";

interface ProfileOutletResponse {
  outlet: {
    shopName: string;
    address: string | null;
    phone: string | null;
    email: string | null;
    logoPath: string | null;
  };
}

const phoneValid = (s: string): boolean => {
  const t = s.trim();
  if (t.length === 0) {
    return true;
  }
  return t.replace(/\D/g, "").length >= 7;
};

const emailValid = (s: string): boolean => {
  const t = s.trim();
  if (t.length === 0) {
    return true;
  }
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t);
};

interface RestaurantDetailsModalProps {
  open: boolean;
  onClose: () => void;
  token: string | null;
}

export const RestaurantDetailsModal = ({ open, onClose, token }: RestaurantDetailsModalProps): JSX.Element | null => {
  const patchOutletIdentity = useSettingsStore((s) => s.patchOutletIdentity);
  const outlet = useSettingsStore((s) => s.outlet);
  const addToast = useUIStore((s) => s.addToast);

  const [shopName, setShopName] = useState("");
  const [address, setAddress] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [savingOutlet, setSavingOutlet] = useState(false);
  const [pendingLogoFile, setPendingLogoFile] = useState<File | null>(null);
  const [pendingPreviewUrl, setPendingPreviewUrl] = useState<string | null>(null);
  const [logoBusy, setLogoBusy] = useState(false);

  const hasServerLogo = Boolean(outlet.logoPath);
  const serverLogoUrl = useOutletLogoBlobUrl(hasServerLogo && open, token);

  useEffect(() => {
    if (!open || !token) {
      return;
    }
    setLoadError(null);
    setPendingLogoFile(null);
    const snap = useSettingsStore.getState().outlet;
    void (async () => {
      try {
        const data = await apiGet<ProfileOutletResponse>("/api/profile", token);
        setShopName(data.outlet.shopName ?? "");
        setAddress(data.outlet.address ?? "");
        setPhone(data.outlet.phone ?? "");
        setEmail(data.outlet.email ?? "");
        patchOutletIdentity({
          shopName: data.outlet.shopName,
          address: data.outlet.address,
          phone: data.outlet.phone,
          email: data.outlet.email,
          logoPath: data.outlet.logoPath,
        });
      } catch {
        setLoadError("Could not load restaurant details.");
        setShopName(snap.shopName ?? "");
        setAddress(snap.address ?? "");
        setPhone(snap.phone ?? "");
        setEmail(snap.email ?? "");
      }
    })();
  }, [open, token, patchOutletIdentity]);

  useEffect(() => {
    if (!pendingLogoFile) {
      setPendingPreviewUrl(null);
      return;
    }
    const u = URL.createObjectURL(pendingLogoFile);
    setPendingPreviewUrl(u);
    return () => {
      URL.revokeObjectURL(u);
    };
  }, [pendingLogoFile]);

  const displayLogoUrl = pendingPreviewUrl ?? serverLogoUrl;

  const handleClose = (): void => {
    setPendingLogoFile(null);
    setLoadError(null);
    onClose();
  };

  const onSaveOutlet = async (): Promise<void> => {
    if (!token) {
      return;
    }
    const name = shopName.trim();
    if (!name) {
      addToast("warning", "Restaurant name is required.");
      return;
    }
    if (!phoneValid(phone)) {
      addToast("warning", "Enter a valid phone number (at least 7 digits).");
      return;
    }
    if (!emailValid(email)) {
      addToast("warning", "Enter a valid email address.");
      return;
    }
    setSavingOutlet(true);
    try {
      const updated = await apiPut<{
        shopName: string;
        address: string | null;
        phone: string | null;
        email: string | null;
        logoPath: string | null;
      }>(
        "/api/profile/restaurant",
        {
          shopName: name,
          address: address.trim() || "",
          phone: phone.trim() || "",
          email: email.trim() || "",
        },
        token
      );
      patchOutletIdentity({
        shopName: updated.shopName,
        address: updated.address,
        phone: updated.phone,
        email: updated.email,
        logoPath: updated.logoPath,
      });
      addToast("success", "Restaurant details updated successfully.");
      handleClose();
    } catch (e) {
      addToast("error", e instanceof ApiError ? e.message : "Could not save restaurant details.");
    } finally {
      setSavingOutlet(false);
    }
  };

  const onPickLogo: React.ChangeEventHandler<HTMLInputElement> = (e) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) {
      return;
    }
    if (!/^image\/(jpeg|jpg|png|webp)$/i.test(f.type) && !/\.(jpe?g|png|webp)$/i.test(f.name)) {
      addToast("warning", "Use a JPEG, PNG, or WebP image.");
      return;
    }
    setPendingLogoFile(f);
  };

  const onUploadLogo = async (): Promise<void> => {
    if (!token || !pendingLogoFile) {
      return;
    }
    const fd = new FormData();
    fd.append("logo", pendingLogoFile);
    setLogoBusy(true);
    try {
      const { logoPath } = await apiPostForm<{ logoPath: string | null }>("/api/profile/logo", fd, token);
      patchOutletIdentity({ logoPath });
      setPendingLogoFile(null);
      addToast("success", "Logo updated.");
    } catch (e) {
      addToast("error", e instanceof ApiError ? e.message : "Could not upload logo.");
    } finally {
      setLogoBusy(false);
    }
  };

  const onRemoveLogo = async (): Promise<void> => {
    if (!token) {
      return;
    }
    setLogoBusy(true);
    try {
      await apiDelete<{ logoPath: string | null }>("/api/profile/logo", token);
      patchOutletIdentity({ logoPath: null });
      setPendingLogoFile(null);
      addToast("success", "Logo removed.");
    } catch (e) {
      addToast("error", e instanceof ApiError ? e.message : "Could not remove logo.");
    } finally {
      setLogoBusy(false);
    }
  };

  if (!open) {
    return null;
  }

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 px-4" role="dialog" aria-modal="true">
      <div className="relative max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-bg-modal bg-bg-card p-6 shadow-xl">
        <button
          type="button"
          className="absolute right-3 top-3 rounded p-1 text-fg-muted hover:bg-bg-modal hover:text-fg-white"
          onClick={handleClose}
          aria-label="Close"
        >
          <X className="h-5 w-5" />
        </button>
        <h3 className="pr-8 text-lg font-semibold text-fg-yellow">Restaurant details</h3>
        <p className="mt-1 text-sm text-fg-muted">
          Outlet identity applies to future operations only; existing receipts keep their snapshots.
        </p>
        {loadError && <p className="mt-2 text-sm text-fg-red">{loadError}</p>}

        <div className="mt-4 space-y-4">
          <div className="space-y-2">
            <Label htmlFor="modal-shop">Restaurant name</Label>
            <Input
              id="modal-shop"
              value={shopName}
              onChange={(e) => setShopName(e.target.value)}
              autoComplete="organization"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="modal-addr">Address</Label>
            <Input id="modal-addr" value={address} onChange={(e) => setAddress(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="modal-phone">Contact number</Label>
            <Input id="modal-phone" value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" />
          </div>
          <div className="space-y-2">
            <Label htmlFor="modal-email">Email</Label>
            <Input
              id="modal-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
            />
          </div>

          <div className="space-y-2">
            <Label>Restaurant logo</Label>
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-bg-modal bg-bg-page">
                {displayLogoUrl ? (
                  <img src={displayLogoUrl} alt="" className="h-full w-full object-cover" />
                ) : (
                  <span className="text-xs text-fg-muted">No logo</span>
                )}
              </div>
              <label className="cursor-pointer">
                <span className="inline-flex h-9 items-center rounded-md bg-bg-modal px-3 text-sm text-fg-white hover:bg-bg-modal/80">
                  Upload logo
                </span>
                <input type="file" accept="image/jpeg,image/jpg,image/png,image/webp" className="hidden" onChange={onPickLogo} />
              </label>
              {pendingLogoFile && (
                <Button type="button" size="sm" onClick={() => void onUploadLogo()} disabled={logoBusy}>
                  {logoBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save image"}
                </Button>
              )}
              {hasServerLogo && !pendingLogoFile && (
                <Button type="button" size="sm" variant="secondary" onClick={() => void onRemoveLogo()} disabled={logoBusy}>
                  Remove logo
                </Button>
              )}
            </div>
          </div>

          <div className="flex flex-col gap-2 pt-2 sm:flex-row">
            <Button type="button" variant="secondary" className="flex-1" onClick={handleClose}>
              Cancel
            </Button>
            <Button type="button" className="flex-1 gap-2" onClick={() => void onSaveOutlet()} disabled={savingOutlet}>
              {savingOutlet && <Loader2 className="h-4 w-4 animate-spin" />}
              Save changes
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
};
