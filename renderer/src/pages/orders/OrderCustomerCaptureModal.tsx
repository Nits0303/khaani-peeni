import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { ApiError, apiGet } from "@renderer/lib/api";
import type { CustomFieldDef } from "@renderer/lib/custom-fields";
import { normalizeCustomFieldValues } from "@renderer/lib/custom-fields";
import { formatMoney } from "@renderer/lib/format-money";
import { useCustomersStore, type CustomerSearchHit } from "@renderer/stores/customers-store";
import { useSettingsStore } from "@renderer/stores/settings-store";

export interface OrderCustomerCapturePayload {
  guest_order: boolean;
  customer_name: string;
  customer_phone: string;
  customer_id: number | null;
  custom_fields?: Record<string, string | number | boolean>;
}

function normalizePhoneInput(s: string): string {
  return s.trim().replace(/\s/g, "");
}

function phoneFieldValid(s: string): boolean {
  if (!s.trim()) {
    return false;
  }
  const n = normalizePhoneInput(s);
  return n.length >= 7 && /^\+?[0-9]+$/.test(n);
}

function useDebounced<T>(value: T, ms: number): T {
  const [d, setD] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setD(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return d;
}

export function OrderCustomerCaptureModal({
  open,
  onClose,
  token,
  title,
  subtitle,
  confirmLabel,
  onSubmit,
  showError,
  customFieldDefs,
}: {
  open: boolean;
  onClose: () => void;
  token: string | null;
  title: string;
  subtitle?: string;
  confirmLabel: string;
  onSubmit: (payload: OrderCustomerCapturePayload) => Promise<void>;
  showError: (m: string) => void;
  customFieldDefs?: CustomFieldDef[];
}): JSX.Element {
  const currencySymbol = useSettingsStore((s) => s.outlet.currencySymbol ?? "₹");
  const setCustomerSearchResults = useCustomersStore((s) => s.setCustomerSearchResults);

  const [guest, setGuest] = useState(false);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [customerId, setCustomerId] = useState<number | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [customerSearchQuery, setCustomerSearchQuery] = useState("");
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchHits, setSearchHits] = useState<CustomerSearchHit[]>([]);
  const [searchNoMatch, setSearchNoMatch] = useState(false);
  const [linkedFromSearch, setLinkedFromSearch] = useState(false);
  const [busy, setBusy] = useState(false);
  const [customValues, setCustomValues] = useState<Record<string, unknown>>({});

  const debouncedPhone = useDebounced(phone, 400);
  const [phoneWarn, setPhoneWarn] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setGuest(false);
      setName("");
      setPhone("");
      setCustomerId(null);
      setSearchOpen(false);
      setCustomerSearchQuery("");
      setSearchLoading(false);
      setSearchHits([]);
      setSearchNoMatch(false);
      setLinkedFromSearch(false);
      setPhoneWarn(null);
      setBusy(false);
      setCustomValues({});
      setCustomerSearchResults([]);
    }
  }, [open, setCustomerSearchResults]);

  useEffect(() => {
    if (!token || guest || !debouncedPhone.trim() || !phoneFieldValid(debouncedPhone)) {
      setPhoneWarn(null);
      return;
    }
    const q = normalizePhoneInput(debouncedPhone);
    let cancelled = false;
    void (async () => {
      try {
        const res = await apiGet<{ in_use: boolean; existing_customer_name?: string; existing_customer_id?: number }>(
          `/api/customers/check-phone?phone=${encodeURIComponent(q)}`,
          token
        );
        if (cancelled) {
          return;
        }
        if (res.in_use && res.existing_customer_name && res.existing_customer_id != null) {
          setCustomerId(res.existing_customer_id);
          setPhoneWarn(
            `Existing profile: ${res.existing_customer_name}. Order will be linked to this phone.`
          );
        } else {
          setCustomerId(null);
          setLinkedFromSearch(false);
          setPhoneWarn(null);
        }
      } catch {
        if (!cancelled) {
          setPhoneWarn(null);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, debouncedPhone, guest]);

  const runCustomerSearch = async (): Promise<void> => {
    if (!token || !customerSearchQuery.trim()) {
      return;
    }
    setSearchLoading(true);
    setSearchNoMatch(false);
    setSearchHits([]);
    try {
      const res = await apiGet<{
        customers: {
          id: number;
          name: string;
          phone: string | null;
          total_spend: number;
          visit_count: number;
        }[];
      }>(
        `/api/customers?search=${encodeURIComponent(customerSearchQuery.trim())}&limit=10&page=1&status=active`,
        token
      );
      const list = res.customers ?? [];
      const hits: CustomerSearchHit[] = list.map((c) => ({
        id: c.id,
        name: c.name,
        phone: c.phone,
        total_spend: c.total_spend,
        visit_count: c.visit_count,
      }));
      setCustomerSearchResults(hits);
      setSearchHits(hits);
      setSearchNoMatch(hits.length === 0);
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Search failed.");
    } finally {
      setSearchLoading(false);
    }
  };

  const useSearchHit = (c: CustomerSearchHit): void => {
    setCustomerId(c.id);
    setName(c.name);
    setPhone(c.phone ?? "");
    setLinkedFromSearch(true);
    setSearchOpen(false);
    setSearchHits([]);
    setSearchNoMatch(false);
  };

  const handleSubmit = async (): Promise<void> => {
    if (guest) {
      setBusy(true);
      try {
        await onSubmit({
          guest_order: true,
          customer_name: name.trim(),
          customer_phone: phone.trim(),
          customer_id: null,
          custom_fields: normalizeCustomFieldValues(customFieldDefs ?? [], customValues),
        });
      } catch (e) {
        showError(e instanceof ApiError ? e.message : "Could not start order.");
      } finally {
        setBusy(false);
      }
      return;
    }
    if (!name.trim()) {
      showError("Customer name is required.");
      return;
    }
    if (!phoneFieldValid(phone)) {
      showError("Enter a valid contact phone (at least 7 digits; optional leading +).");
      return;
    }
    setBusy(true);
    try {
      await onSubmit({
        guest_order: false,
        customer_name: name.trim(),
        customer_phone: normalizePhoneInput(phone),
        customer_id: customerId,
        custom_fields: normalizeCustomFieldValues(customFieldDefs ?? [], customValues),
      });
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not start order.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] max-h-[90vh] w-full max-w-md -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-xl">
          <Dialog.Title className="text-lg font-semibold text-fg-white">{title}</Dialog.Title>
          {subtitle ? <p className="mt-2 text-sm text-fg-muted">{subtitle}</p> : null}
          <div className="mt-4 space-y-3">
            <label className="flex cursor-pointer items-center gap-2 text-sm text-fg-muted">
              <input type="checkbox" checked={guest} onChange={(e) => setGuest(e.target.checked)} />
              Guest / walk-in — no customer profile (phone not required)
            </label>

            {!guest ? (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    className="min-w-0 flex-1"
                    placeholder="Customer name *"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                  {linkedFromSearch ? (
                    <span className="shrink-0 rounded bg-fg-green/20 px-2 py-1 text-xs text-fg-green">
                      Linked to profile
                    </span>
                  ) : null}
                </div>
                <div>
                  <Input
                    placeholder="Contact phone *"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className={phone.trim() && !phoneFieldValid(phone) ? "border-fg-red/60" : ""}
                  />
                  {phone.trim() && !phoneFieldValid(phone) ? (
                    <p className="mt-1 text-xs text-fg-red">At least 7 digits; optional leading +.</p>
                  ) : null}
                  {phoneWarn && phoneFieldValid(phone) ? (
                    <p className="mt-1 text-xs text-fg-yellow">{phoneWarn}</p>
                  ) : null}
                </div>
                <p className="text-xs text-fg-muted">
                  New phone numbers create a customer record automatically. Different names on the same phone are saved on
                  that profile.
                </p>
                {!searchOpen ? (
                  <Button type="button" variant="secondary" size="sm" onClick={() => setSearchOpen(true)}>
                    Search customer by name
                  </Button>
                ) : (
                  <div className="space-y-3 rounded-md border border-bg-modal/80 bg-bg-page/40 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs text-fg-muted">Search existing customers by name (optional)</p>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          setSearchOpen(false);
                          setCustomerSearchQuery("");
                          setSearchHits([]);
                          setSearchNoMatch(false);
                        }}
                      >
                        Close Search
                      </Button>
                    </div>
                    <div className="flex gap-2">
                      <Input
                        placeholder="Type customer name…"
                        value={customerSearchQuery}
                        onChange={(e) => setCustomerSearchQuery(e.target.value)}
                      />
                      <Button type="button" variant="secondary" disabled={searchLoading} onClick={() => void runCustomerSearch()}>
                        {searchLoading ? "…" : "Search"}
                      </Button>
                    </div>
                    {searchHits.length > 0 ? (
                      <ul className="space-y-2">
                        {searchHits.map((c) => (
                          <li
                            key={c.id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded border border-bg-modal bg-bg-card px-3 py-2"
                          >
                            <div>
                              <p className="font-medium text-fg-white">{c.name}</p>
                              {c.phone ? <p className="text-xs text-fg-muted">{c.phone}</p> : null}
                              <p className="text-xs text-fg-muted">
                                Spend {formatMoney(currencySymbol, c.total_spend)} · {c.visit_count} visits
                              </p>
                            </div>
                            <Button
                              type="button"
                              size="sm"
                              className="bg-accent text-bg-page hover:brightness-110"
                              onClick={() => useSearchHit(c)}
                            >
                              Use This Customer
                            </Button>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {searchNoMatch ? (
                      <p className="text-sm text-fg-muted">No match — enter name and phone above; a new profile will be created.</p>
                    ) : null}
                    <p className="text-xs text-fg-muted">
                      You can close this panel and continue with the entered name and phone.
                    </p>
                  </div>
                )}
                {(customFieldDefs ?? []).length > 0 ? (
                  <div className="space-y-2 rounded border border-bg-modal/70 p-3">
                    <p className="text-xs uppercase tracking-wide text-fg-muted">Additional fields</p>
                    {(customFieldDefs ?? []).map((f) => (
                      <div key={f.id}>
                        <label className="text-xs text-fg-muted">
                          {f.field_name}
                          {f.is_required === 1 ? <span className="text-fg-red"> *</span> : null}
                        </label>
                        {f.field_type === "BOOLEAN" ? (
                          <label className="mt-1 inline-flex items-center gap-2 text-sm text-fg-white">
                            <input
                              type="checkbox"
                              checked={customValues[f.field_name] === true}
                              onChange={(e) =>
                                setCustomValues((prev) => ({ ...prev, [f.field_name]: e.target.checked }))
                              }
                            />
                            Yes
                          </label>
                        ) : (
                          <Input
                            className="mt-1"
                            type={f.field_type === "DATE" ? "date" : f.field_type === "NUMBER" ? "number" : "text"}
                            value={String(customValues[f.field_name] ?? "")}
                            onChange={(e) =>
                              setCustomValues((prev) => ({
                                ...prev,
                                [f.field_name]:
                                  f.field_type === "NUMBER" ? Number.parseFloat(e.target.value) : e.target.value,
                              }))
                            }
                          />
                        )}
                      </div>
                    ))}
                  </div>
                ) : null}
              </>
            ) : (
              <p className="text-xs text-fg-yellow">
                Guest orders are not linked for loyalty or spend tracking. Use only when the customer will not share a
                phone.
              </p>
            )}
          </div>
          <div className="mt-6 flex gap-2">
            <Button type="button" variant="secondary" className="flex-1" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="button"
              className="flex-1 bg-accent text-bg-page hover:brightness-110"
              disabled={busy}
              onClick={() => void handleSubmit()}
            >
              {busy ? "…" : confirmLabel}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
