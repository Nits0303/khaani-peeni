import { useCallback, useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Download, MoreHorizontal, Plus, Search, X } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { Label } from "@renderer/components/ui/label";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@renderer/components/ui/dropdown-menu";
import { ConfirmationModal } from "@renderer/components/modals/ConfirmationModal";
import { ApiError, apiGet, apiPost, apiPut, getApiErrorMessage } from "@renderer/lib/api";
import { useAuthStore } from "@renderer/stores/auth-store";
import { useToast } from "@renderer/hooks/useToast";
import { cn } from "@renderer/lib/utils";

export interface SupplierRow {
  id: number;
  branch_id: string;
  name: string;
  contact_name: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  gst_number: string | null;
  payment_terms: string | null;
  is_active: boolean;
  active_orders_count: number;
  created_at: string;
  updated_at: string;
}

const PAYMENT_TERMS = ["", "Advance", "Net 7", "Net 15", "Net 30", "Net 60", "COD"] as const;
const GSTIN_REGEX = /^\d{2}[A-Z]{5}\d{4}[A-Z]\dZ[A-Z0-9]$/;

const isValidGstin = (v: string): boolean => GSTIN_REGEX.test(v.trim().toUpperCase());

const csvField = (v: string | number | null | undefined): string => {
  if (v === null || v === undefined) return "";
  const s = String(v);
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
};

interface SuppliersResponse {
  suppliers: SupplierRow[];
}

export const SuppliersTab = ({ canManage }: { canManage: boolean }): JSX.Element => {
  const token = useAuthStore((s) => s.token);
  const { showError, showSuccess } = useToast();

  const [search, setSearch] = useState("");
  const [showInactive, setShowInactive] = useState(false);
  const [rows, setRows] = useState<SupplierRow[]>([]);
  const [loading, setLoading] = useState(true);

  const [editTarget, setEditTarget] = useState<SupplierRow | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [pendingDeactivate, setPendingDeactivate] = useState<SupplierRow | null>(null);
  const [pendingReactivate, setPendingReactivate] = useState<SupplierRow | null>(null);

  const fetchSuppliers = useCallback(async (): Promise<void> => {
    if (!token) return;
    setLoading(true);
    try {
      const res = await apiGet<SuppliersResponse>(
        `/api/stock/suppliers?active_only=${showInactive ? "false" : "true"}`,
        token
      );
      setRows(res.suppliers ?? []);
    } catch (e) {
      showError(getApiErrorMessage(e, "Could not load suppliers."));
    } finally {
      setLoading(false);
    }
  }, [token, showInactive, showError]);

  useEffect(() => {
    void fetchSuppliers();
  }, [fetchSuppliers]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    const base = showInactive ? rows.filter((r) => !r.is_active) : rows;
    if (!term) return base;
    return base.filter((r) =>
      [r.name, r.contact_name, r.phone, r.email, r.gst_number]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(term))
    );
  }, [rows, search, showInactive]);

  const exportCsv = (): void => {
    const header = ["Name", "Contact", "Phone", "Email", "Address", "GST Number", "Payment Terms", "Active", "Active Orders"];
    const lines = [header.join(",")];
    for (const r of filtered) {
      lines.push(
        [
          r.name,
          r.contact_name ?? "",
          r.phone ?? "",
          r.email ?? "",
          r.address ?? "",
          r.gst_number ?? "",
          r.payment_terms ?? "",
          r.is_active ? "Yes" : "No",
          r.active_orders_count,
        ]
          .map(csvField)
          .join(",")
      );
    }
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `suppliers-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const doDeactivate = async (): Promise<void> => {
    if (!pendingDeactivate || !token) return;
    try {
      await apiPut<SupplierRow>(`/api/stock/suppliers/${pendingDeactivate.id}/deactivate`, {}, token);
      showSuccess("Supplier deactivated.");
      setPendingDeactivate(null);
      void fetchSuppliers();
    } catch (e) {
      const msg = e instanceof ApiError ? e.message : "Could not deactivate supplier.";
      showError(msg);
    }
  };

  const doReactivate = async (): Promise<void> => {
    if (!pendingReactivate || !token) return;
    try {
      await apiPut<SupplierRow>(`/api/stock/suppliers/${pendingReactivate.id}/reactivate`, {}, token);
      showSuccess("Supplier reactivated.");
      setPendingReactivate(null);
      void fetchSuppliers();
    } catch (e) {
      showError(getApiErrorMessage(e, "Could not reactivate supplier."));
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative min-w-[280px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-muted" />
          <Input
            placeholder="Search suppliers..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="bg-bg-card pl-9"
            aria-label="Search suppliers"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-sm text-fg-muted">
            <input
              type="checkbox"
              checked={showInactive}
              onChange={(e) => setShowInactive(e.target.checked)}
              className="rounded border-bg-modal bg-bg-card"
            />
            Show inactive
          </label>
          <Button type="button" variant="secondary" size="sm" onClick={exportCsv}>
            <Download className="mr-2 h-4 w-4" />
            Export CSV
          </Button>
          {canManage ? (
            <Button
              type="button"
              size="sm"
              className="bg-accent text-bg-page hover:brightness-110"
              onClick={() => setAddOpen(true)}
            >
              <Plus className="mr-2 h-4 w-4" />
              Add Supplier
            </Button>
          ) : null}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto rounded-xl border border-bg-modal bg-bg-card">
        {loading ? (
          <div className="p-8 text-center text-fg-muted">Loading suppliers…</div>
        ) : filtered.length === 0 ? (
          <div className="p-8 text-center text-fg-muted">
            {search.trim()
              ? "No suppliers match your search."
              : showInactive
              ? "No inactive suppliers found."
              : rows.length === 0
                ? "No suppliers yet. Click Add Supplier to create the first one."
                : "No suppliers match your search."}
          </div>
        ) : (
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-bg-page/40 text-xs uppercase tracking-wide text-fg-muted">
              <tr>
                <th className="px-4 py-3 text-left font-medium">Supplier Name</th>
                <th className="px-4 py-3 text-left font-medium">Contact</th>
                <th className="px-4 py-3 text-left font-medium">Phone</th>
                <th className="px-4 py-3 text-left font-medium">Email</th>
                <th className="px-4 py-3 text-left font-medium">GST Number</th>
                <th className="px-4 py-3 text-left font-medium">Payment Terms</th>
                <th className="px-4 py-3 text-right font-medium">Active Orders</th>
                <th className="px-4 py-3 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((r) => (
                <tr
                  key={r.id}
                  className={cn(
                    "border-t border-bg-modal/50",
                    !r.is_active && "opacity-55"
                  )}
                >
                  <td className="px-4 py-3 font-medium">
                    {canManage ? (
                      <button
                        type="button"
                        className="text-fg-white hover:text-accent"
                        onClick={() => setEditTarget(r)}
                      >
                        {r.name}
                      </button>
                    ) : (
                      <span className="text-fg-white">{r.name}</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-fg-muted">{r.contact_name || "—"}</td>
                  <td className="px-4 py-3 text-fg-muted">{r.phone || "—"}</td>
                  <td className="px-4 py-3 text-fg-muted">{r.email || "—"}</td>
                  <td className="px-4 py-3 font-mono text-xs text-fg-muted">{r.gst_number || "—"}</td>
                  <td className="px-4 py-3 text-fg-muted">{r.payment_terms || "—"}</td>
                  <td className="px-4 py-3 text-right text-fg-white">{r.active_orders_count}</td>
                  <td className="px-4 py-3 text-right">
                    {canManage ? (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button type="button" size="icon" variant="ghost" aria-label="Supplier actions">
                            <MoreHorizontal className="h-4 w-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="z-50">
                          <DropdownMenuItem onClick={() => setEditTarget(r)}>Edit</DropdownMenuItem>
                          {r.is_active ? (
                            <DropdownMenuItem
                              className="text-fg-red"
                              onClick={() => setPendingDeactivate(r)}
                            >
                              Deactivate
                            </DropdownMenuItem>
                          ) : (
                            <DropdownMenuItem
                              className="text-fg-green"
                              onClick={() => setPendingReactivate(r)}
                            >
                              Reactivate
                            </DropdownMenuItem>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {addOpen ? (
        <SupplierFormModal
          mode="add"
          token={token}
          onClose={() => setAddOpen(false)}
          onSaved={() => {
            setAddOpen(false);
            void fetchSuppliers();
          }}
        />
      ) : null}
      {editTarget ? (
        <SupplierFormModal
          mode="edit"
          token={token}
          initial={editTarget}
          onClose={() => setEditTarget(null)}
          onSaved={() => {
            setEditTarget(null);
            void fetchSuppliers();
          }}
        />
      ) : null}

      <ConfirmationModal
        open={Boolean(pendingDeactivate)}
        title="Deactivate supplier"
        description={
          pendingDeactivate
            ? `Deactivate "${pendingDeactivate.name}"? They will be hidden from supplier pickers.`
            : ""
        }
        destructive
        onCancel={() => setPendingDeactivate(null)}
        onConfirm={() => void doDeactivate()}
      />
      <ConfirmationModal
        open={Boolean(pendingReactivate)}
        title="Reactivate supplier"
        description={
          pendingReactivate
            ? `Reactivate "${pendingReactivate.name}" and make them available for new POs?`
            : ""
        }
        onCancel={() => setPendingReactivate(null)}
        onConfirm={() => void doReactivate()}
      />
    </div>
  );
};

const SupplierFormModal = ({
  mode,
  token,
  initial,
  onClose,
  onSaved,
}: {
  mode: "add" | "edit";
  token: string | null;
  initial?: SupplierRow;
  onClose: () => void;
  onSaved: () => void;
}): JSX.Element => {
  const { showError, showSuccess } = useToast();
  const [name, setName] = useState(initial?.name ?? "");
  const [contactName, setContactName] = useState(initial?.contact_name ?? "");
  const [phone, setPhone] = useState(initial?.phone ?? "");
  const [email, setEmail] = useState(initial?.email ?? "");
  const [address, setAddress] = useState(initial?.address ?? "");
  const [gst, setGst] = useState(initial?.gst_number ?? "");
  const [paymentTerms, setPaymentTerms] = useState(initial?.payment_terms ?? "");
  const [gstError, setGstError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const checkGstOnBlur = (): void => {
    const v = gst.trim();
    if (!v) {
      setGstError(null);
      return;
    }
    setGstError(isValidGstin(v) ? null : "Invalid GSTIN format.");
  };

  const canSubmit = name.trim().length > 0 && !gstError && !saving;

  const submit = async (): Promise<void> => {
    if (!token || !canSubmit) return;
    setSaving(true);
    try {
      const body = {
        name: name.trim(),
        contact_name: contactName.trim() || null,
        phone: phone.trim() || null,
        email: email.trim() || null,
        address: address.trim() || null,
        gst_number: gst.trim() ? gst.trim().toUpperCase() : null,
        payment_terms: paymentTerms || null,
      };
      if (mode === "add") {
        await apiPost("/api/stock/suppliers", body, token);
        showSuccess("Supplier added.");
      } else if (initial) {
        await apiPut(`/api/stock/suppliers/${initial.id}`, body, token);
        showSuccess("Supplier updated.");
      }
      onSaved();
    } catch (e) {
      showError(getApiErrorMessage(e, "Save failed."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] w-full max-w-lg -translate-x-1/2 -translate-y-1/2 rounded-lg border border-bg-modal bg-bg-modal shadow-xl">
          <div className="flex items-center justify-between border-b border-bg-modal/70 p-5">
            <Dialog.Title className="text-lg font-semibold text-fg-yellow">
              {mode === "add" ? "Add supplier" : `Edit supplier — ${initial?.name ?? ""}`}
            </Dialog.Title>
            <Button type="button" size="icon" variant="ghost" aria-label="Close" onClick={onClose}>
              <X className="h-5 w-5" />
            </Button>
          </div>
          <div className="max-h-[70vh] space-y-3 overflow-y-auto p-5">
            <div>
              <Label className="text-fg-muted">Name *</Label>
              <Input className="mt-1" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div>
              <Label className="text-fg-muted">Contact name</Label>
              <Input className="mt-1" value={contactName} onChange={(e) => setContactName(e.target.value)} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-fg-muted">Phone</Label>
                <Input className="mt-1" value={phone} onChange={(e) => setPhone(e.target.value)} />
              </div>
              <div>
                <Label className="text-fg-muted">Email</Label>
                <Input className="mt-1" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
              </div>
            </div>
            <div>
              <Label className="text-fg-muted">Address</Label>
              <textarea
                className="mt-1 w-full rounded-md border border-bg-modal bg-bg-card px-3 py-2 text-sm text-fg-white placeholder:text-fg-muted focus:outline-none focus:ring-2 focus:ring-accent"
                rows={3}
                value={address}
                onChange={(e) => setAddress(e.target.value)}
              />
            </div>
            <div>
              <Label className="text-fg-muted">GST Number</Label>
              <Input
                className={cn("mt-1 font-mono uppercase", gstError && "border-fg-red/60")}
                value={gst}
                onChange={(e) => setGst(e.target.value.toUpperCase())}
                onBlur={checkGstOnBlur}
                placeholder="22ABCDE1234F1Z5"
                maxLength={15}
              />
              {gstError ? <p className="mt-1 text-xs text-fg-red">{gstError}</p> : null}
            </div>
            <div>
              <Label className="text-fg-muted">Payment terms</Label>
              <select
                className="mt-1 h-10 w-full rounded-md border border-bg-modal bg-bg-card px-3 text-sm text-fg-white focus:outline-none focus:ring-2 focus:ring-accent"
                value={paymentTerms ?? ""}
                onChange={(e) => setPaymentTerms(e.target.value)}
              >
                {PAYMENT_TERMS.map((p) => (
                  <option key={p || "blank"} value={p}>
                    {p === "" ? "—" : p}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="flex justify-end gap-2 border-t border-bg-modal/70 p-4">
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="button"
              className="bg-accent text-bg-page hover:brightness-110"
              disabled={!canSubmit}
              onClick={() => void submit()}
            >
              {saving ? "Saving…" : mode === "add" ? "Save supplier" : "Save changes"}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
