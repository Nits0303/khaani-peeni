import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Check, ChevronRight } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { Label } from "@renderer/components/ui/label";
import { cn } from "@renderer/lib/utils";
import { ApiError, apiGet, apiPost } from "@renderer/lib/api";
import type { SetupStatusPayload } from "@renderer/stores/bootstrap-store";
import { useBootstrapStore } from "@renderer/stores/bootstrap-store";

const OUTLET_TYPES = [
  {
    value: "DINE_IN",
    title: "Dine-in",
    description: "Customers are served at tables. Table assignment and floor service apply.",
  },
  {
    value: "QSR",
    title: "QSR (Quick Service Restaurant)",
    description: "Counter-based service with no table assignments — fast pickup and tokens.",
  },
  {
    value: "CLOUD_KITCHEN",
    title: "Cloud Kitchen",
    description: "Delivery and takeaway only — no dine-in on the premises.",
  },
] as const;

const CURRENCIES = [
  { label: "Indian Rupee (₹ — INR)", symbol: "₹", code: "INR" },
  { label: "US Dollar ($ — USD)", symbol: "$", code: "USD" },
  { label: "Euro (€ — EUR)", symbol: "€", code: "EUR" },
  { label: "British Pound (£ — GBP)", symbol: "£", code: "GBP" },
  { label: "UAE Dirham (AED)", symbol: "د.إ", code: "AED" },
  { label: "Singapore Dollar (SGD)", symbol: "S$", code: "SGD" },
] as const;

const TIMEZONES = [
  "Asia/Kolkata (UTC+05:30)",
  "Asia/Delhi (UTC+05:30)",
  "Asia/Calcutta (UTC+05:30)",
  "Asia/Chennai (UTC+05:30)",
  "Asia/Mumbai (UTC+05:30)",
  "Asia/Dubai (UTC+04:00)",
  "Asia/Singapore (UTC+08:00)",
  "Asia/Tokyo (UTC+09:00)",
  "Asia/Shanghai (UTC+08:00)",
  "Asia/Hong_Kong (UTC+08:00)",
  "Europe/London (UTC±00:00)",
  "Europe/Paris (UTC+01:00)",
  "Europe/Berlin (UTC+01:00)",
  "America/New_York (UTC-05:00)",
  "America/Chicago (UTC-06:00)",
  "America/Denver (UTC-07:00)",
  "America/Los_Angeles (UTC-08:00)",
  "Australia/Sydney (UTC+10:00)",
  "Pacific/Auckland (UTC+12:00)",
];

const GSTIN_REGEX = /^\d{2}[A-Z]{5}\d{4}[A-Z]\dZ[A-Z0-9]$/;

const extractTzId = (display: string): string => display.split(" (")[0] ?? display;

export const SetupWizard = (): JSX.Element => {
  const navigate = useNavigate();
  const [step, setStep] = useState(0);
  const [branchName, setBranchName] = useState("");
  const [branchCode, setBranchCode] = useState("");
  const step0Valid = branchName.trim().length > 0 && /^[A-Z0-9]{2,6}$/.test(branchCode.trim());

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const [shopName, setShopName] = useState("");
  const [outletTypes, setOutletTypes] = useState<string[]>([]);
  const [currencyCode, setCurrencyCode] = useState("");
  const [timezoneDisplay, setTimezoneDisplay] = useState("");
  const [tzFilter, setTzFilter] = useState("");

  const [fullName, setFullName] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [showPw2, setShowPw2] = useState(false);

  const [gstin, setGstin] = useState("");
  const [fssai, setFssai] = useState("");
  const [gstRate, setGstRate] = useState(5);
  const [taxMode, setTaxMode] = useState<"EXCLUSIVE" | "INCLUSIVE">("EXCLUSIVE");
  const [taxCalcMode, setTaxCalcMode] = useState<"ON_DISCOUNTED" | "ON_SUBTOTAL">("ON_DISCOUNTED");

  const [step1Touched, setStep1Touched] = useState(false);
  const [step2Touched, setStep2Touched] = useState(false);

  const selectedCurrency = CURRENCIES.find((c) => c.code === currencyCode);
  const filteredTz = TIMEZONES.filter((t) => t.toLowerCase().includes(tzFilter.toLowerCase()));

  const step1Valid =
    shopName.trim().length > 0 && outletTypes.length > 0 && currencyCode.length > 0 && timezoneDisplay.length > 0;

  const usernameValid = /^[a-zA-Z0-9_]{4,}$/.test(username);
  const passwordRules =
    password.length >= 8 && /[a-z]/.test(password) && /[A-Z]/.test(password) && /\d/.test(password);
  const passwordsMatch = password === confirmPassword && confirmPassword.length > 0;
  const step2Valid =
    fullName.trim().length > 0 && usernameValid && passwordRules && passwordsMatch;
  const step2Errors: string[] = [];
  if (!fullName.trim()) step2Errors.push("Full name is required.");
  if (username.length > 0 && !usernameValid) {
    step2Errors.push("Username must be at least 4 characters and use only letters, numbers, or underscores.");
  }
  if (password.length > 0 && !passwordRules) {
    step2Errors.push("Password must be 8+ characters with uppercase, lowercase, and a number.");
  }
  if (confirmPassword.length > 0 && !passwordsMatch) {
    step2Errors.push("Confirm password must exactly match password.");
  }

  const gstinOk = gstin.trim().length === 0 || GSTIN_REGEX.test(gstin.trim().toUpperCase());
  const fssaiOk = fssai.trim().length === 0 || /^\d{14}$/.test(fssai.trim());
  const step3CanSubmit = gstinOk && fssaiOk;

  const pwStrength =
    password.length < 8 ? "weak" : !/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/\d/.test(password) ? "fair" : "strong";

  const toggleOutletType = (value: string): void => {
    setOutletTypes((prev) =>
      prev.includes(value) ? prev.filter((v) => v !== value) : [...prev, value]
    );
  };

  const completeSetup = async (): Promise<void> => {
    setSubmitting(true);
    setSubmitError(null);
    try {
      await apiPost("/api/setup/complete", {
        step0: {
          branchName: branchName.trim(),
          branchCode: branchCode.trim().toUpperCase(),
        },
        step1: {
          shopName: shopName.trim(),
          outletTypes,
          currencyCode,
          currencySymbol: selectedCurrency?.symbol ?? "₹",
          timezone: extractTzId(timezoneDisplay),
        },
        step2: {
          fullName: fullName.trim(),
          username,
          password,
        },
        step3: {
          gstin: gstin.trim() || undefined,
          fssaiNumber: fssai.trim() || undefined,
          gstRatePercent: gstRate,
          taxMode,
          taxCalcMode,
        },
      });
      useBootstrapStore.getState().applySetupStatus({ setupComplete: true, activeStaff: [] });
      navigate("/login", { replace: true, state: { setupMessage: "Setup complete. Please log in to continue." } });
      void apiGet<SetupStatusPayload>("/api/setup/status", null)
        .then((status) => useBootstrapStore.getState().applySetupStatus(status))
        .catch(() => {});
    } catch (e) {
      if (e instanceof ApiError) {
        setSubmitError(e.message);
      } else {
        setSubmitError(e instanceof Error ? e.message : "Something went wrong. Please try again.");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-bg-page px-4 py-10">
      <div className="mx-auto max-w-3xl rounded-xl border border-bg-modal bg-bg-card p-8 shadow-lg">
        <div className="mb-8 flex items-center justify-center gap-4">
          {[0, 1, 2, 3].map((s) => (
            <div key={s} className="flex items-center gap-2">
              <div
                className={cn(
                  "flex h-10 w-10 items-center justify-center rounded-full border-2 text-sm font-semibold",
                  step > s && "border-accent bg-accent text-fg-white",
                  step === s && "border-accent text-accent",
                  step < s && "border-fg-muted text-fg-muted"
                )}
              >
                {step > s ? <Check className="h-5 w-5" /> : s}
              </div>
              {s < 3 && <ChevronRight className="h-4 w-4 text-fg-muted" />}
            </div>
          ))}
        </div>

        {step === 0 && (
          <div className="space-y-6">
            <h2 className="text-xl font-semibold text-fg-yellow">Create Your First Branch</h2>
            <div className="space-y-2">
              <Label htmlFor="branchName">Branch name</Label>
              <Input
                id="branchName"
                value={branchName}
                onChange={(e) => setBranchName(e.target.value)}
                placeholder="e.g. Main Branch, Ahmedabad Outlet"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="branchCode">Branch code</Label>
              <Input
                id="branchCode"
                value={branchCode}
                onChange={(e) => setBranchCode(e.target.value.toUpperCase().slice(0, 6))}
                placeholder="e.g. MAIN, AMD"
              />
              <p className="text-xs text-fg-muted">
                The branch code appears in invoice numbers, e.g. AMD-2026-04-09-00001.
              </p>
            </div>
            <Button className="w-full" disabled={!step0Valid} onClick={() => setStep(1)}>
              Next
            </Button>
          </div>
        )}

        {step === 1 && (
          <div className="space-y-6">
            <h2 className="text-xl font-semibold text-fg-yellow">Shop details</h2>
            <div className="space-y-2">
              <Label htmlFor="shopName">Shop name</Label>
              <Input
                id="shopName"
                value={shopName}
                onChange={(e) => setShopName(e.target.value)}
                placeholder="Restaurant name"
              />
              {step1Touched && !shopName.trim() && <p className="text-sm text-fg-red">Shop name is required.</p>}
            </div>
            <div className="space-y-3">
              <Label>Outlet type</Label>
              <div className="grid gap-3">
                {OUTLET_TYPES.map((o) => (
                  <button
                    key={o.value}
                    type="button"
                    onClick={() => toggleOutletType(o.value)}
                    className={cn(
                      "rounded-lg border p-4 text-left transition-colors",
                      outletTypes.includes(o.value) ? "border-accent bg-bg-modal/50" : "border-bg-modal hover:bg-bg-modal/30"
                    )}
                  >
                    <p className="font-medium text-fg-white">{o.title}</p>
                    <p className="mt-1 text-sm text-fg-muted">{o.description}</p>
                  </button>
                ))}
              </div>
              <p className="text-xs text-fg-muted">You can select one or more outlet types.</p>
              {step1Touched && outletTypes.length === 0 && <p className="text-sm text-fg-red">Please select at least one outlet type.</p>}
            </div>
            <div className="space-y-2">
              <Label htmlFor="currency">Currency</Label>
              <select
                id="currency"
                className="flex h-10 w-full rounded-md border border-bg-modal bg-bg-page px-3 text-fg-white"
                value={currencyCode}
                onChange={(e) => setCurrencyCode(e.target.value)}
              >
                <option value="">Select currency</option>
                {CURRENCIES.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.label}
                  </option>
                ))}
              </select>
              {step1Touched && !currencyCode && <p className="text-sm text-fg-red">Currency is required.</p>}
            </div>
            <div className="space-y-2">
              <Label htmlFor="tz">Timezone</Label>
              <Input
                id="tz"
                placeholder="Search timezones..."
                value={tzFilter}
                onChange={(e) => setTzFilter(e.target.value)}
                className="mb-2"
              />
              <select
                className="flex h-40 w-full rounded-md border border-bg-modal bg-bg-page px-3 py-2 text-fg-white"
                size={6}
                value={timezoneDisplay}
                onChange={(e) => setTimezoneDisplay(e.target.value)}
              >
                <option value="">Select timezone</option>
                {filteredTz.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
              {step1Touched && !timezoneDisplay && <p className="text-sm text-fg-red">Timezone is required.</p>}
            </div>
            <Button
              className="w-full"
              disabled={!step1Valid}
              onClick={() => {
                setStep1Touched(true);
                if (step1Valid) setStep(2);
              }}
            >
              Next
            </Button>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-6">
            <h2 className="text-xl font-semibold text-fg-yellow">Admin account</h2>
            <div className="space-y-2">
              <Label htmlFor="fullName">Full name</Label>
              <Input id="fullName" value={fullName} onChange={(e) => setFullName(e.target.value)} />
              {!fullName.trim() && step2Touched && <p className="text-sm text-fg-red">Full name is required.</p>}
            </div>
            <div className="space-y-2">
              <Label htmlFor="username">Username</Label>
              <Input id="username" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" />
              {username.length > 0 && !usernameValid && (
                <p className="text-sm text-fg-red">At least 4 characters; letters, numbers, and underscores only.</p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="password">Password</Label>
              <div className="flex gap-2">
                <Input
                  id="password"
                  type={showPw ? "text" : "password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="new-password"
                />
                <Button type="button" variant="secondary" onClick={() => setShowPw(!showPw)}>
                  {showPw ? "Hide" : "Show"}
                </Button>
              </div>
              <div className="flex gap-1 pt-1">
                <span className={cn("h-1 flex-1 rounded", pwStrength === "weak" ? "bg-fg-red" : "bg-bg-modal")} />
                <span
                  className={cn(
                    "h-1 flex-1 rounded",
                    pwStrength === "fair" ? "bg-fg-yellow" : pwStrength === "strong" ? "bg-fg-green" : "bg-bg-modal"
                  )}
                />
                <span className={cn("h-1 flex-1 rounded", pwStrength === "strong" ? "bg-fg-green" : "bg-bg-modal")} />
              </div>
              <p className="text-xs text-fg-muted">8+ characters with uppercase, lowercase, and a number.</p>
              {password.length > 0 && !passwordRules && (
                <p className="text-sm text-fg-red">Password does not yet meet all requirements.</p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="confirm">Confirm password</Label>
              <div className="flex gap-2">
                <Input
                  id="confirm"
                  type={showPw2 ? "text" : "password"}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  autoComplete="new-password"
                />
                <Button type="button" variant="secondary" onClick={() => setShowPw2(!showPw2)}>
                  {showPw2 ? "Hide" : "Show"}
                </Button>
              </div>
              {confirmPassword.length > 0 && !passwordsMatch && (
                <p className="text-sm text-fg-red">Passwords do not match.</p>
              )}
            </div>
            {step2Errors.length > 0 && (
              <p className="text-sm text-fg-red">{step2Errors[0]}</p>
            )}
            <div className="flex gap-2">
              <Button variant="secondary" className="flex-1" onClick={() => setStep(1)}>
                Back
              </Button>
              <Button
                className="flex-1"
                disabled={!step2Valid}
                onClick={() => {
                  setStep2Touched(true);
                  if (step2Valid) setStep(3);
                }}
              >
                Next
              </Button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-6">
            <h2 className="text-xl font-semibold text-fg-yellow">Billing preferences</h2>
            <div className="space-y-2">
              <Label htmlFor="gstin">GSTIN (optional)</Label>
              <Input id="gstin" value={gstin} onChange={(e) => setGstin(e.target.value.toUpperCase())} maxLength={15} />
              {gstin.trim().length > 0 && (
                <p className={cn("text-sm", gstinOk ? "text-fg-green" : "text-fg-red")}>
                  {gstinOk ? "✓ Valid GSTIN format" : "Invalid GSTIN format"}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="fssai">FSSAI license (optional)</Label>
              <Input id="fssai" value={fssai} onChange={(e) => setFssai(e.target.value.replace(/\D/g, "").slice(0, 14))} />
              {fssai.trim().length > 0 && (
                <p className={cn("text-sm", fssaiOk ? "text-fg-green" : "text-fg-red")}>
                  {fssaiOk ? "✓ 14 digits" : "Must be exactly 14 digits"}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label>GST rate: {gstRate}%</Label>
              <input
                type="range"
                min={0}
                max={18}
                step={1}
                value={gstRate}
                onChange={(e) => setGstRate(Number(e.target.value))}
                className="w-full accent-accent"
              />
              <p className="text-sm text-fg-muted">Applies to all taxable items. Stored precisely in the database (paise).</p>
            </div>
            <div className="space-y-2">
              <Label>Tax display mode</Label>
              <div className="grid gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setTaxMode("EXCLUSIVE")}
                  className={cn(
                    "rounded-lg border p-3 text-left text-sm",
                    taxMode === "EXCLUSIVE" ? "border-accent bg-bg-modal/50" : "border-bg-modal"
                  )}
                >
                  <span className="font-medium text-fg-white">Exclusive</span>
                  <p className="mt-1 text-fg-muted">Tax shown as a separate line on the invoice.</p>
                </button>
                <button
                  type="button"
                  onClick={() => setTaxMode("INCLUSIVE")}
                  className={cn(
                    "rounded-lg border p-3 text-left text-sm",
                    taxMode === "INCLUSIVE" ? "border-accent bg-bg-modal/50" : "border-bg-modal"
                  )}
                >
                  <span className="font-medium text-fg-white">Inclusive</span>
                  <p className="mt-1 text-fg-muted">Displayed prices already include tax.</p>
                </button>
              </div>
            </div>
            <div className="space-y-2">
              <Label>Tax calculation mode</Label>
              <div className="grid gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setTaxCalcMode("ON_DISCOUNTED")}
                  className={cn(
                    "rounded-lg border p-3 text-left text-sm",
                    taxCalcMode === "ON_DISCOUNTED" ? "border-accent bg-bg-modal/50" : "border-bg-modal"
                  )}
                >
                  <span className="font-medium text-fg-white">Tax on discounted total</span>
                  <p className="mt-1 text-fg-muted">Discounts apply first; GST is calculated on the reduced amount.</p>
                </button>
                <button
                  type="button"
                  onClick={() => setTaxCalcMode("ON_SUBTOTAL")}
                  className={cn(
                    "rounded-lg border p-3 text-left text-sm",
                    taxCalcMode === "ON_SUBTOTAL" ? "border-accent bg-bg-modal/50" : "border-bg-modal"
                  )}
                >
                  <span className="font-medium text-fg-white">Tax on subtotal</span>
                  <p className="mt-1 text-fg-muted">GST is calculated on the full subtotal before discounts (e.g. subtotal ₹1000, tax on ₹1000, then discount).</p>
                </button>
              </div>
            </div>
            {submitError && <p className="text-sm text-fg-red">{submitError}</p>}
            {!step3CanSubmit && (
              <p className="text-sm text-fg-red">Fix invalid GSTIN or FSSAI before completing setup.</p>
            )}
            <div className="flex gap-2">
              <Button variant="secondary" className="flex-1" onClick={() => setStep(2)}>
                Back
              </Button>
              <Button className="flex-1" disabled={!step3CanSubmit || submitting} onClick={() => void completeSetup()}>
                {submitting ? "Saving…" : "Complete setup"}
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
