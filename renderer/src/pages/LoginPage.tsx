import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Building2, Eye, EyeOff, Loader2, Lock, Soup, User } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { Label } from "@renderer/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@renderer/components/ui/tabs";
import { ApiError, apiGet, apiPost } from "@renderer/lib/api";
import { getDefaultAuthenticatedPath } from "@renderer/lib/default-home-path";
import type { UserProfile } from "@shared/types";
import { useAuthStore } from "@renderer/stores/auth-store";
import type { SetupStatusPayload } from "@renderer/stores/bootstrap-store";
import { useBootstrapStore } from "@renderer/stores/bootstrap-store";
import { cn } from "@renderer/lib/utils";
import { Badge } from "@renderer/components/ui/badge";

export const LoginPage = (): JSX.Element => {
  const navigate = useNavigate();
  const location = useLocation();
  const login = useAuthStore((s) => s.login);
  const pinStaff = useBootstrapStore((s) => s.pinStaff);

  const [username, setUsername] = useState("");
  const [branchCode, setBranchCode] = useState("");
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const userRef = useRef<HTMLInputElement>(null);

  const [pinTab, setPinTab] = useState<"password" | "pin">("password");
  const [pinUserId, setPinUserId] = useState<number | null>(null);
  const [pinDigits, setPinDigits] = useState("");
  const [pinError, setPinError] = useState<string | null>(null);
  const [pinShake, setPinShake] = useState(false);
  const [pendingSuperAdminAuth, setPendingSuperAdminAuth] = useState<{
    token: string;
    user: UserProfile;
    permissions: string[];
  } | null>(null);
  const [branches, setBranches] = useState<
    { id: string; name: string; code: string; address?: string | null; isActive: number }[]
  >([]);

  useEffect(() => {
    const state = location.state as { setupMessage?: string } | null;
    if (state?.setupMessage) {
      setFlash(state.setupMessage);
      navigate(location.pathname, { replace: true, state: {} });
    }
  }, [location, navigate]);

  useEffect(() => {
    void (async () => {
      try {
        const status = await apiGet<SetupStatusPayload>("/api/setup/status", null);
        if (status.setupComplete) {
          useBootstrapStore.getState().applySetupStatus(status);
        }
      } catch {
        /* PIN list may stay empty until retry */
      }
    })();
  }, []);

  useEffect(() => {
    if (pinTab === "password") {
      userRef.current?.focus();
    }
  }, [pinTab]);

  const onPasswordLogin = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const data = await apiPost<{
        token: string;
        user: UserProfile;
        permissions: string[];
      }>("/api/auth/login", { branch_code: branchCode, username, password });
      if (data.user.isSuperAdmin) {
        const branchData = await apiGet<{
          branches: { id: string; name: string; code: string; address?: string | null; isActive: number }[];
        }>("/api/branches", data.token);
        setBranches((branchData.branches ?? []).filter((b) => b.isActive === 1));
        setPendingSuperAdminAuth(data);
        return;
      }
      login(data.token, data.user, data.permissions);
      navigate(getDefaultAuthenticatedPath(data.permissions), { replace: true });
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code === "ACCOUNT_DEACTIVATED") {
          setError("This account has been deactivated. Please contact your administrator.");
        } else if (err.code === "BRANCH_CODE_REQUIRED") {
          setError("Branch code is required for staff login.");
        } else if (err.code === "BRANCH_INACTIVE") {
          setError("This branch is currently inactive. Please contact your system administrator.");
        } else if (err.code === "INVALID_CREDENTIALS") {
          setError("Invalid username or password. Please try again.");
        } else {
          setError("Something went wrong. Please try again.");
        }
      } else {
        setError("Something went wrong. Please try again.");
      }
    } finally {
      setLoading(false);
    }
  };

  const appendPin = (d: string): void => {
    if (pinDigits.length >= 6) return;
    setPinDigits((p) => p + d);
    setPinError(null);
  };

  const backspacePin = (): void => {
    setPinDigits((p) => p.slice(0, -1));
    setPinError(null);
  };

  const submitPin = async (): Promise<void> => {
    if (pinUserId == null) return;
    if (pinDigits.length < 4 || pinDigits.length > 6) {
      setPinError("PIN must be 4 to 6 digits.");
      return;
    }
    setPinError(null);
    try {
      const data = await apiPost<{
        token: string;
        user: UserProfile;
        permissions: string[];
      }>("/api/auth/pin-login", { user_id: pinUserId, pin: pinDigits });
      login(data.token, data.user, data.permissions);
      navigate(getDefaultAuthenticatedPath(data.permissions), { replace: true });
    } catch (err) {
      setPinDigits("");
      if (err instanceof ApiError) {
        if (err.code === "NO_PIN_CONFIGURED") {
          setPinError(
            "No PIN set up for this account. Please use password login. After signing in, use “Set quick login PIN” in the sidebar."
          );
        } else if (err.code === "INVALID_PIN" || err.code === "INVALID_CREDENTIALS") {
          setPinError("Incorrect PIN. Please try again.");
          setPinShake(true);
          setTimeout(() => setPinShake(false), 400);
        } else {
          setPinError("Something went wrong. Please try again.");
        }
      } else {
        setPinError("Something went wrong. Please try again.");
      }
    }
  };

  const selectedStaff = pinStaff.find((s) => s.id === pinUserId);

  const switchBranch = async (targetBranchId: string | null): Promise<void> => {
    if (!pendingSuperAdminAuth) {
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const switched = await apiPost<{
        token: string;
        user: UserProfile;
        permissions: string[];
      }>(
        "/api/auth/switch-branch",
        { target_branch_id: targetBranchId },
        pendingSuperAdminAuth.token
      );
      login(switched.token, switched.user, switched.permissions);
      if (targetBranchId) {
        window.location.assign("/");
      } else {
        window.location.assign("/settings/branches");
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError("Something went wrong. Please try again.");
      }
    } finally {
      setLoading(false);
    }
  };

  if (pendingSuperAdminAuth) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-bg-page px-4 py-10">
        <div className="w-full max-w-3xl rounded-xl border border-bg-modal bg-bg-card p-8 shadow-lg">
          <h2 className="text-xl font-semibold text-fg-white">Select Branch</h2>
          <p className="mt-1 text-sm text-fg-muted">Choose an active branch to continue, or enter global branch management mode.</p>
          <div className="mt-5 grid gap-3 sm:grid-cols-2">
            {branches.map((b) => (
              <button
                key={b.id}
                type="button"
                onClick={() => void switchBranch(b.id)}
                className="rounded-lg border border-bg-modal bg-bg-page p-4 text-left hover:bg-bg-modal/40"
                disabled={loading}
              >
                <div className="flex items-center gap-2">
                  <Building2 className="h-4 w-4 text-accent" />
                  <span className="font-medium text-fg-white">{b.name}</span>
                  <span className="rounded bg-fg-blue/20 px-2 py-0.5 text-[10px] font-semibold text-fg-blue">{b.code}</span>
                </div>
                <p className="mt-2 text-xs text-fg-muted">{b.address || "No address provided"}</p>
              </button>
            ))}
          </div>
          {error && <p className="mt-4 text-sm text-fg-red">{error}</p>}
          <Button
            type="button"
            className="mt-5"
            variant="secondary"
            disabled={loading}
            onClick={() => void switchBranch(null)}
          >
            Go to Branch Management
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-bg-page px-4 py-10">
      <div className="w-full max-w-md rounded-xl border border-bg-modal bg-bg-card p-8 shadow-lg">
        <div className="mb-6 text-center">
          <div className="mb-2 flex items-center justify-center gap-2">
            <Soup className="h-8 w-8 text-accent" />
            <h1 className="text-2xl font-bold text-accent">khaani-peeni</h1>
          </div>
          <p className="text-sm text-fg-muted">Restaurant POS System</p>
        </div>

        {flash && <p className="mb-4 rounded-md bg-bg-modal/60 p-3 text-center text-sm text-fg-green">{flash}</p>}

        <Tabs value={pinTab} onValueChange={(v) => setPinTab(v as "password" | "pin")}>
          <TabsList className="grid w-full grid-cols-2">
            <TabsTrigger value="password">Password Login</TabsTrigger>
            <TabsTrigger value="pin">PIN Login</TabsTrigger>
          </TabsList>

          <TabsContent value="password">
            <form onSubmit={(e) => void onPasswordLogin(e)} className="mt-6 space-y-4">
              <div className="space-y-2">
                <Label htmlFor="branchCode">Branch Code</Label>
                <Input
                  id="branchCode"
                  placeholder="e.g. MAIN, AMD"
                  value={branchCode}
                  onChange={(e) => setBranchCode(e.target.value.toUpperCase())}
                  maxLength={6}
                  autoComplete="off"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="user">Username</Label>
                <div className="relative">
                  <User className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-muted" />
                  <Input
                    ref={userRef}
                    id="user"
                    className="pl-10"
                    placeholder="Enter your username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    autoComplete="username"
                  />
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="pass">Password</Label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-muted" />
                  <Input
                    id="pass"
                    type={showPw ? "text" : "password"}
                    className="pl-10 pr-10"
                    placeholder="Enter your password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete="current-password"
                  />
                  <button
                    type="button"
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-fg-muted hover:bg-bg-modal hover:text-fg-white"
                    onClick={() => setShowPw(!showPw)}
                    aria-label={showPw ? "Hide password" : "Show password"}
                  >
                    {showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
              {error && <p className="text-sm text-fg-red">{error}</p>}
              <Button type="submit" className="w-full gap-2" disabled={loading}>
                {loading && <Loader2 className="h-4 w-4 animate-spin" />}
                Login
              </Button>
              <button
                type="button"
                className="w-full text-center text-sm text-fg-muted underline hover:text-fg-white"
                onClick={() => setPinTab("pin")}
              >
                Use PIN Login
              </button>
            </form>
          </TabsContent>

          <TabsContent value="pin" className="mt-6">
            {pinUserId == null ? (
              <div>
                <p className="mb-4 text-center text-fg-white">Select your name to continue.</p>
                <div className="max-h-80 space-y-2 overflow-y-auto pr-1">
                  {pinStaff.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => {
                        setPinUserId(s.id);
                        setPinDigits("");
                        setPinError(null);
                      }}
                      className="flex w-full items-center justify-between rounded-lg border border-bg-modal bg-bg-page p-3 text-left transition-colors hover:bg-bg-modal/50"
                    >
                      <span className="font-medium text-fg-white">{s.name}</span>
                      <Badge variant="secondary">{s.roleName}</Badge>
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="mt-4 w-full text-sm text-fg-muted underline"
                  onClick={() => setPinTab("password")}
                >
                  Use password login
                </button>
              </div>
            ) : (
              <div>
                <div className="mb-4 text-center">
                  <p className="font-semibold text-fg-white">{selectedStaff?.name}</p>
                  <p className="text-sm text-fg-muted">{selectedStaff?.roleName}</p>
                </div>
                <div
                  className={cn(
                    "mb-4 flex h-10 min-h-10 items-center justify-center gap-1 rounded-md border border-bg-modal bg-bg-page px-2",
                    pinShake && "animate-shake"
                  )}
                >
                  {Array.from({ length: pinDigits.length }).map((_, i) => (
                    <span key={i} className="text-lg text-fg-white">
                      •
                    </span>
                  ))}
                </div>
                {pinError && <p className="mb-2 text-center text-sm text-fg-red">{pinError}</p>}
                <div className="grid grid-cols-3 gap-2">
                  {["1", "2", "3", "4", "5", "6", "7", "8", "9", "⌫", "0", "go"].map((k) => {
                    const isGo = k === "go";
                    const pinOk = pinDigits.length >= 4 && pinDigits.length <= 6;
                    return (
                      <Button
                        key={k}
                        type="button"
                        variant="secondary"
                        className={cn(
                          "h-12",
                          isGo &&
                            cn(
                              "!bg-transparent font-semibold",
                              pinOk
                                ? "!border-2 !border-accent !text-accent hover:!bg-accent/15 hover:!text-accent"
                                : "!border-2 !border-bg-modal !text-fg-muted"
                            )
                        )}
                        disabled={isGo && !pinOk}
                        aria-label={isGo ? "Submit PIN and log in" : undefined}
                        onClick={() => {
                          if (k === "⌫") backspacePin();
                          else if (k === "go") void submitPin();
                          else appendPin(k);
                        }}
                      >
                        {isGo ? "=" : k === "⌫" ? "⌫" : k}
                      </Button>
                    );
                  })}
                </div>
                <Button type="button" variant="ghost" className="mt-4 w-full" onClick={() => setPinUserId(null)}>
                  Back
                </Button>
              </div>
            )}
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
};
