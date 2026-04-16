import { useCallback, useEffect, useState } from "react";
import { Eye, EyeOff, KeyRound, Loader2, LogOut, Pencil } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { SetPinModal } from "@renderer/components/auth/SetPinModal";
import { RestaurantDetailsModal } from "@renderer/components/profile/RestaurantDetailsModal";
import { ApiError, apiGet, apiPost, apiPut } from "@renderer/lib/api";
import { Avatar, AvatarFallback } from "@renderer/components/ui/avatar";
import { Badge } from "@renderer/components/ui/badge";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { Label } from "@renderer/components/ui/label";
import { cn } from "@renderer/lib/utils";
import { AUTH_TOKEN_STORAGE_KEY } from "@shared/constants";
import { useAuthStore } from "@renderer/stores/auth-store";
import { useSettingsStore } from "@renderer/stores/settings-store";
import { useUIStore } from "@renderer/stores/ui-store";

interface ProfileGetResponse {
  outlet: {
    shopName: string;
    address: string | null;
    phone: string | null;
    email: string | null;
    logoPath: string | null;
  };
  user: {
    name: string;
    username: string;
    roleName: string;
  };
}

const passwordStrengthLabel = (pw: string): "weak" | "fair" | "strong" => {
  if (pw.length < 8) {
    return "weak";
  }
  if (!/[a-z]/.test(pw) || !/[A-Z]/.test(pw) || !/\d/.test(pw)) {
    return "fair";
  }
  return "strong";
};

const roleBadgeClass = (roleName: string): string => {
  if (roleName === "Admin") {
    return "bg-accent text-fg-white";
  }
  if (roleName === "Cashier") {
    return "bg-fg-blue/25 text-fg-blue";
  }
  if (roleName === "Waiter") {
    return "bg-fg-green/25 text-fg-green";
  }
  if (roleName === "Kitchen Staff") {
    return "bg-fg-yellow/25 text-fg-yellow";
  }
  return "bg-bg-modal text-fg-muted";
};

export const ProfilePage = (): JSX.Element => {
  const navigate = useNavigate();
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const updateUser = useAuthStore((s) => s.updateUser);
  const canConfigure = useAuthStore((s) => s.hasPermission("CAN_CONFIGURE_SETTINGS"));
  const outlet = useSettingsStore((s) => s.outlet);
  const patchOutletIdentity = useSettingsStore((s) => s.patchOutletIdentity);
  const addToast = useUIStore((s) => s.addToast);

  const [displayName, setDisplayName] = useState("");
  const [displayUsername, setDisplayUsername] = useState("");
  const [personalSaving, setPersonalSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [restaurantModalOpen, setRestaurantModalOpen] = useState(false);
  const [pinModalOpen, setPinModalOpen] = useState(false);
  const [pwExpanded, setPwExpanded] = useState(false);

  const [curPw, setCurPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [newPw2, setNewPw2] = useState("");
  const [showCur, setShowCur] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showNew2, setShowNew2] = useState(false);
  const [pwFieldError, setPwFieldError] = useState<string | null>(null);
  const [pwBusy, setPwBusy] = useState(false);

  useEffect(() => {
    if (user) {
      setDisplayName(user.name);
      setDisplayUsername(user.username);
    }
  }, [user?.id, user?.name, user?.username]);

  useEffect(() => {
    if (!token) {
      return;
    }
    setLoadError(null);
    const outletSnap = useSettingsStore.getState().outlet;
    void (async () => {
      try {
        const data = await apiGet<ProfileGetResponse>("/api/profile", token);
        patchOutletIdentity({
          shopName: data.outlet.shopName,
          address: data.outlet.address,
          phone: data.outlet.phone,
          email: data.outlet.email,
          logoPath: data.outlet.logoPath,
        });
      } catch {
        setLoadError("Could not load outlet information.");
        patchOutletIdentity({
          shopName: outletSnap.shopName,
          address: outletSnap.address,
          phone: outletSnap.phone,
          email: outletSnap.email,
          logoPath: outletSnap.logoPath,
        });
      }
    })();
  }, [token, patchOutletIdentity]);

  const resetPasswordForm = useCallback((): void => {
    setCurPw("");
    setNewPw("");
    setNewPw2("");
    setPwFieldError(null);
    setShowCur(false);
    setShowNew(false);
    setShowNew2(false);
  }, []);

  const collapsePasswordForm = (): void => {
    resetPasswordForm();
    setPwExpanded(false);
  };

  const newPwOk =
    newPw.length >= 8 && /[a-z]/.test(newPw) && /[A-Z]/.test(newPw) && /\d/.test(newPw) && newPw === newPw2;
  const changePwEnabled = curPw.length > 0 && newPwOk;
  const strength = passwordStrengthLabel(newPw);

  const initial =
    displayName.trim().length && displayName.trim()[0]
      ? displayName.trim()[0]!.toUpperCase()
      : user?.name?.trim()[0]
        ? user.name.trim()[0]!.toUpperCase()
        : "?";

  const personalDirty =
    Boolean(user) &&
    (displayName.trim() !== (user?.name ?? "") || displayUsername.trim() !== (user?.username ?? ""));

  const onSavePersonal = async (): Promise<void> => {
    if (!token || !user) {
      return;
    }
    const name = displayName.trim();
    const username = displayUsername.trim();
    if (!name) {
      addToast("warning", "Name cannot be empty.");
      return;
    }
    if (username.length < 4 || !/^[a-zA-Z0-9_]+$/.test(username)) {
      addToast(
        "warning",
        "Username must be at least 4 characters and use only letters, numbers, and underscores."
      );
      return;
    }
    setPersonalSaving(true);
    try {
      const updated = await apiPut<{
        id: number;
        name: string;
        username: string;
        roleName: string;
        roleId: number;
      }>(
        "/api/profile/me",
        { name, username },
        token
      );
      updateUser({
        name: updated.name,
        username: updated.username,
        roleName: updated.roleName,
        roleId: updated.roleId,
      });
      addToast("success", "Profile updated successfully.");
    } catch (e) {
      if (e instanceof ApiError && e.code === "USERNAME_TAKEN") {
        addToast("error", e.message);
      } else {
        addToast("error", e instanceof ApiError ? e.message : "Could not update profile.");
      }
    } finally {
      setPersonalSaving(false);
    }
  };

  const onLogout = (): void => {
    const t = localStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
    if (t) {
      void apiPost("/api/auth/logout", {}, t);
    }
    logout();
    navigate("/login", { replace: true });
  };

  const onChangePassword = async (): Promise<void> => {
    if (!token || !changePwEnabled) {
      return;
    }
    setPwFieldError(null);
    setPwBusy(true);
    try {
      await apiPost<{ ok: boolean }>(
        "/api/auth/change-password",
        {
          current_password: curPw,
          new_password: newPw,
          confirm_new_password: newPw2,
        },
        token
      );
      collapsePasswordForm();
      addToast(
        "success",
        "Password changed successfully. You will be logged out of all other devices."
      );
    } catch (e) {
      if (e instanceof ApiError && e.code === "INVALID_PASSWORD") {
        setPwFieldError(e.message);
      } else if (e instanceof ApiError) {
        addToast("error", e.message);
      } else {
        addToast("error", "Could not change password.");
      }
    } finally {
      setPwBusy(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="mx-auto w-full max-w-2xl pb-8">
      <h1 className="mb-6 text-2xl font-semibold text-fg-yellow">Profile</h1>
      {loadError && <p className="mb-4 text-sm text-fg-red">{loadError}</p>}

      <div className="space-y-6 rounded-xl border border-bg-modal bg-bg-card p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
          <Avatar className="h-16 w-16 shrink-0 border border-bg-modal">
            <AvatarFallback className="bg-accent text-lg font-semibold text-fg-white">{initial}</AvatarFallback>
          </Avatar>
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-xs font-medium uppercase tracking-wide text-fg-muted">Role</p>
            <Badge className={cn(roleBadgeClass(user?.roleName ?? ""))}>{user?.roleName ?? "—"}</Badge>
          </div>
        </div>

        <div className="space-y-4 border-t border-bg-modal pt-6">
          <h2 className="text-sm font-semibold text-fg-yellow">Personal details</h2>
          <div className="space-y-2">
            <Label htmlFor="prof-name">Full name</Label>
            <Input
              id="prof-name"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              autoComplete="name"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="prof-user">Username</Label>
            <Input
              id="prof-user"
              value={displayUsername}
              onChange={(e) => setDisplayUsername(e.target.value)}
              autoComplete="username"
              spellCheck={false}
            />
            <p className="text-xs text-fg-muted">4+ characters; letters, numbers, and underscores only.</p>
          </div>
          <Button
            type="button"
            className="gap-2"
            disabled={!personalDirty || personalSaving}
            onClick={() => void onSavePersonal()}
          >
            {personalSaving && <Loader2 className="h-4 w-4 animate-spin" />}
            Save personal details
          </Button>
        </div>

        <div className="space-y-3 border-t border-bg-modal pt-6">
          <h2 className="text-sm font-semibold text-fg-yellow">Restaurant</h2>
          <div className="rounded-lg border border-bg-modal bg-bg-page/40 p-4">
            <p className="text-xs font-medium uppercase tracking-wide text-fg-muted">Current outlet</p>
            <p className="mt-1 truncate text-base font-medium text-fg-white">{outlet.shopName ?? "—"}</p>
          </div>
          {canConfigure ? (
            <Button type="button" variant="secondary" className="gap-2" onClick={() => setRestaurantModalOpen(true)}>
              <Pencil className="h-4 w-4" />
              Edit restaurant details
            </Button>
          ) : null}
        </div>

        <div className="flex flex-col gap-3 border-t border-bg-modal pt-6">
          {!pwExpanded ? (
            <Button type="button" variant="secondary" className="w-full sm:w-auto" onClick={() => setPwExpanded(true)}>
              Change password
            </Button>
          ) : (
            <div className="space-y-4 rounded-lg border border-bg-modal bg-bg-page/30 p-4">
              <h3 className="text-sm font-semibold text-fg-yellow">Change password</h3>
              <div className="space-y-2">
                <Label htmlFor="pw-cur">Current password</Label>
                <div className="relative">
                  <Input
                    id="pw-cur"
                    type={showCur ? "text" : "password"}
                    autoComplete="current-password"
                    value={curPw}
                    onChange={(e) => {
                      setCurPw(e.target.value);
                      setPwFieldError(null);
                    }}
                    className="pr-10"
                  />
                  <button
                    type="button"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-fg-muted hover:text-fg-white"
                    onClick={() => setShowCur((v) => !v)}
                    aria-label={showCur ? "Hide password" : "Show password"}
                  >
                    {showCur ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                {pwFieldError && <p className="text-sm text-fg-red">{pwFieldError}</p>}
              </div>
              <div className="space-y-2">
                <Label htmlFor="pw-new">New password</Label>
                <div className="relative">
                  <Input
                    id="pw-new"
                    type={showNew ? "text" : "password"}
                    autoComplete="new-password"
                    value={newPw}
                    onChange={(e) => setNewPw(e.target.value)}
                    className="pr-10"
                  />
                  <button
                    type="button"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-fg-muted hover:text-fg-white"
                    onClick={() => setShowNew((v) => !v)}
                    aria-label={showNew ? "Hide password" : "Show password"}
                  >
                    {showNew ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                {newPw.length > 0 && (
                  <div className="flex gap-1 pt-1">
                    {(["weak", "fair", "strong"] as const).map((tier, i) => (
                      <span
                        key={tier}
                        className={cn(
                          "h-1 flex-1 rounded-full bg-bg-modal",
                          (strength === "strong" && i <= 2) ||
                            (strength === "fair" && i <= 1) ||
                            (strength === "weak" && i === 0)
                            ? strength === "weak"
                              ? "bg-fg-red/80"
                              : strength === "fair"
                                ? "bg-fg-yellow/80"
                                : "bg-fg-green/80"
                            : ""
                        )}
                      />
                    ))}
                  </div>
                )}
                <p className="text-xs text-fg-muted">8+ characters with uppercase, lowercase, and a number.</p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="pw-new2">Confirm new password</Label>
                <div className="relative">
                  <Input
                    id="pw-new2"
                    type={showNew2 ? "text" : "password"}
                    autoComplete="new-password"
                    value={newPw2}
                    onChange={(e) => setNewPw2(e.target.value)}
                    className="pr-10"
                  />
                  <button
                    type="button"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-fg-muted hover:text-fg-white"
                    onClick={() => setShowNew2((v) => !v)}
                    aria-label={showNew2 ? "Hide password" : "Show password"}
                  >
                    {showNew2 ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                {newPw2.length > 0 && (
                  <p className={cn("text-xs", newPw === newPw2 ? "text-fg-green" : "text-fg-red")}>
                    {newPw === newPw2 ? "Passwords match" : "Passwords do not match"}
                  </p>
                )}
              </div>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button type="button" variant="ghost" className="sm:flex-1" onClick={collapsePasswordForm}>
                  Cancel
                </Button>
                <Button
                  type="button"
                  className="gap-2 sm:flex-1"
                  disabled={!changePwEnabled || pwBusy}
                  onClick={() => void onChangePassword()}
                >
                  {pwBusy && <Loader2 className="h-4 w-4 animate-spin" />}
                  Update password
                </Button>
              </div>
            </div>
          )}

          <Button type="button" variant="secondary" className="w-full gap-2 sm:w-auto" onClick={() => setPinModalOpen(true)}>
            <KeyRound className="h-4 w-4" />
            Set quick login PIN
          </Button>

          <Button
            type="button"
            variant="secondary"
            className="w-full gap-2 border border-fg-red/40 text-fg-red hover:bg-fg-red/10 sm:w-auto"
            onClick={onLogout}
          >
            <LogOut className="h-4 w-4" />
            Log out
          </Button>
        </div>
      </div>
      </div>

      <RestaurantDetailsModal open={restaurantModalOpen} onClose={() => setRestaurantModalOpen(false)} token={token} />
      <SetPinModal open={pinModalOpen} onClose={() => setPinModalOpen(false)} />
    </div>
  );
};
