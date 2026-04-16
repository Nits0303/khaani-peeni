import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import * as Dialog from "@radix-ui/react-dialog";
import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu";
import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  Clock,
  Filter,
  Pencil,
  Receipt,
  Search,
  Star,
  UserCheck,
  Trash2,
  UserRound,
  UserX,
  Wallet,
  X,
} from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { ConfirmationModal } from "@renderer/components/modals/ConfirmationModal";
import { Input } from "@renderer/components/ui/input";
import { Label } from "@renderer/components/ui/label";
import { Sheet, SheetContent } from "@renderer/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@renderer/components/ui/tooltip";
import { ApiError, apiDelete, apiGet, apiPost, apiPut, getApiErrorMessage } from "@renderer/lib/api";
import type { CustomFieldDef } from "@renderer/lib/custom-fields";
import { normalizeCustomFieldValues } from "@renderer/lib/custom-fields";
import { formatMoney } from "@renderer/lib/format-money";
import { useAuthStore } from "@renderer/stores/auth-store";
import { useCustomersStore } from "@renderer/stores/customers-store";
import { useSettingsStore } from "@renderer/stores/settings-store";
import { useToast } from "@renderer/hooks/useToast";
import { cn } from "@renderer/lib/utils";

type StatusFilter = "all" | "active" | "inactive";

interface CustomerRow {
  id: number;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  custom_fields?: Record<string, unknown>;
  /** Display names seen on orders for this phone (deduped); may match `name`. */
  known_names?: string[];
  loyalty_points: number;
  total_spend: number;
  visit_count: number;
  last_visit: string | null;
  is_active: boolean;
}

interface ReceiptHistoryRow {
  id: number;
  receipt_number: string;
  billed_at: string;
  order_type: string;
  payment_status: string;
  payment_mode_name: string | null;
  total_amount: number;
  status: string;
}

function useDebounced<T>(value: T, ms: number): T {
  const [d, setD] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setD(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return d;
}

function formatRelativeLastVisit(iso: string | null): string {
  if (!iso) {
    return "No visits yet";
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return "No visits yet";
  }
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startThat = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dayDiff = Math.round((startToday.getTime() - startThat.getTime()) / 86400000);
  if (dayDiff === 0) {
    const hm = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
    return `Today at ${hm}`;
  }
  if (dayDiff === 1) {
    return "Yesterday";
  }
  if (dayDiff > 1 && dayDiff < 7) {
    return `${dayDiff} days ago`;
  }
  if (dayDiff >= 7 && dayDiff < 30) {
    const w = Math.floor(dayDiff / 7);
    return `${w} week${w === 1 ? "" : "s"} ago`;
  }
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function formatDetailDate(iso: string | null): string {
  if (!iso) {
    return "No visits yet";
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return "—";
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
}

function formatBilledRow(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return iso;
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function customerNameAliases(c: Pick<CustomerRow, "name" | "known_names">): string[] {
  const primary = c.name.trim().toLowerCase();
  const raw = c.known_names ?? [];
  return raw.filter((n) => n.trim() && n.trim().toLowerCase() !== primary);
}

function normalizePhoneInput(s: string): string {
  return s.trim().replace(/\s/g, "");
}

function phoneFieldValid(s: string): boolean {
  if (!s.trim()) {
    return true;
  }
  const n = normalizePhoneInput(s);
  return n.length >= 7 && /^\+?[0-9]+$/.test(n);
}

function emailFieldValid(s: string): boolean {
  if (!s.trim()) {
    return true;
  }
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim());
}

const orderTypeClass = (t: string): string => {
  if (t === "DINE_IN") {
    return "bg-fg-green/20 text-fg-green";
  }
  if (t === "TAKEAWAY") {
    return "bg-blue-500/20 text-blue-300";
  }
  if (t === "DELIVERY") {
    return "bg-fg-yellow/20 text-fg-yellow";
  }
  return "bg-bg-modal text-fg-muted";
};

export const CustomersPage = (): JSX.Element => {
  const token = useAuthStore((s) => s.token);
  const permissions = useAuthStore((s) => s.permissions);
  const canManageStaff = permissions.includes("CAN_MANAGE_STAFF");
  const canCreateOrder = permissions.includes("CAN_CREATE_ORDER");
  const currencySymbol = useSettingsStore((s) => s.outlet.currencySymbol ?? "₹");
  const { showSuccess, showError } = useToast();
  const navigate = useNavigate();
  const setSelectedCustomerIdStore = useCustomersStore((s) => s.setSelectedCustomerId);

  const [search, setSearch] = useState("");
  const debouncedSearch = useDebounced(search, 300);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [page, setPage] = useState(1);
  const [listBump, setListBump] = useState(0);
  const [loading, setLoading] = useState(true);
  const [rows, setRows] = useState<CustomerRow[]>([]);
  const [totalPages, setTotalPages] = useState(1);
  const [totalCount, setTotalCount] = useState(0);

  const [addOpen, setAddOpen] = useState(false);
  const [editCustomer, setEditCustomer] = useState<CustomerRow | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailId, setDetailId] = useState<number | null>(null);
  const [detailCustomer, setDetailCustomer] = useState<CustomerRow | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [historyRows, setHistoryRows] = useState<ReceiptHistoryRow[]>([]);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyTotalPages, setHistoryTotalPages] = useState(1);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [showVoided, setShowVoided] = useState(false);

  const [confirmDeactivate, setConfirmDeactivate] = useState<CustomerRow | null>(null);
  const [confirmReactivate, setConfirmReactivate] = useState<CustomerRow | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<CustomerRow | null>(null);
  const [customerCustomFields, setCustomerCustomFields] = useState<CustomFieldDef[]>([]);

  const fetchList = useCallback(async (): Promise<void> => {
    if (!token) {
      return;
    }
    setLoading(true);
    try {
      const q = new URLSearchParams();
      if (debouncedSearch.trim()) {
        q.set("search", debouncedSearch.trim());
      }
      q.set("status", statusFilter);
      q.set("page", String(page));
      q.set("limit", "25");
      const res = await apiGet<{
        customers: CustomerRow[];
        total_count: number;
        total_pages: number;
        page: number;
      }>(`/api/customers?${q.toString()}`, token);
      setRows(res.customers ?? []);
      setTotalCount(res.total_count ?? 0);
      setTotalPages(Math.max(1, res.total_pages ?? 1));
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not load customers.");
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [token, debouncedSearch, statusFilter, page, listBump, showError]);

  const fetchCustomerCustomFields = useCallback(async (): Promise<void> => {
    if (!token) {
      return;
    }
    try {
      const data = await apiGet<CustomFieldDef[]>("/api/settings/custom-fields?applies_to=CUSTOMER", token);
      setCustomerCustomFields(Array.isArray(data) ? data : []);
    } catch {
      setCustomerCustomFields([]);
    }
  }, [token]);

  useEffect(() => {
    void fetchList();
  }, [fetchList]);

  useEffect(() => {
    if (addOpen || editCustomer) {
      void fetchCustomerCustomFields();
    }
  }, [addOpen, editCustomer, fetchCustomerCustomFields]);

  useEffect(() => {
    setPage(1);
  }, [debouncedSearch, statusFilter]);

  const openDetail = (id: number): void => {
    setDetailId(id);
    setDetailOpen(true);
    setSelectedCustomerIdStore(id);
    setHistoryPage(1);
    setShowVoided(false);
  };

  const closeDetail = (): void => {
    setDetailOpen(false);
    setDetailId(null);
    setDetailCustomer(null);
    setHistoryRows([]);
    setSelectedCustomerIdStore(null);
  };

  const loadDetailCustomer = useCallback(async (): Promise<void> => {
    if (!token || detailId == null) {
      setDetailCustomer(null);
      return;
    }
    setDetailLoading(true);
    try {
      const c = await apiGet<CustomerRow>(`/api/customers/${detailId}`, token);
      setDetailCustomer(c);
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not load customer.");
      closeDetail();
    } finally {
      setDetailLoading(false);
    }
  }, [token, detailId, showError]);

  useEffect(() => {
    if (detailOpen && detailId != null) {
      void loadDetailCustomer();
    }
  }, [detailOpen, detailId, loadDetailCustomer]);

  const loadHistory = useCallback(async (): Promise<void> => {
    if (!token || detailId == null) {
      return;
    }
    setHistoryLoading(true);
    try {
      const q = new URLSearchParams();
      q.set("page", String(historyPage));
      q.set("limit", "10");
      if (showVoided) {
        q.set("include_voided", "true");
      }
      const res = await apiGet<{
        receipts: ReceiptHistoryRow[];
        total_pages: number;
      }>(`/api/customers/${detailId}/orders?${q.toString()}`, token);
      setHistoryRows(res.receipts ?? []);
      setHistoryTotalPages(Math.max(1, res.total_pages ?? 1));
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not load order history.");
      setHistoryRows([]);
    } finally {
      setHistoryLoading(false);
    }
  }, [token, detailId, historyPage, showVoided, showError]);

  useEffect(() => {
    if (detailOpen && detailId != null) {
      void loadHistory();
    }
  }, [detailOpen, detailId, loadHistory]);

  const upsertRowInList = (c: CustomerRow): void => {
    setRows((prev) => {
      const i = prev.findIndex((x) => x.id === c.id);
      if (i >= 0) {
        const n = [...prev];
        n[i] = c;
        return n;
      }
      return [c, ...prev];
    });
    setDetailCustomer((d) => (d && d.id === c.id ? c : d));
  };

  const removeCustomerFromList = (id: number): void => {
    setRows((prev) => prev.filter((x) => x.id !== id));
    setTotalCount((n) => Math.max(0, n - 1));
    setDetailCustomer((d) => (d?.id === id ? null : d));
    if (detailId === id) {
      closeDetail();
    }
  };

  const filterBadge = statusFilter !== "all";

  const emptyNoData =
    !loading && rows.length === 0 && totalCount === 0 && !debouncedSearch.trim() && statusFilter === "all";
  const emptyFiltered = !loading && rows.length === 0 && !emptyNoData;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 p-4">
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-bg-modal bg-bg-card px-4 py-3">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-muted" aria-hidden />
          <Input
            className="h-10 pl-9"
            placeholder="Search by name, phone, or email…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search customers"
          />
        </div>
        <DropdownMenuPrimitive.Root>
          <DropdownMenuPrimitive.Trigger asChild>
            <Button type="button" variant="secondary" className="relative gap-2">
              <Filter className="h-4 w-4" aria-hidden />
              Filter
              {filterBadge ? (
                <span className="absolute -right-1 -top-1 flex h-4 min-w-[1rem] items-center justify-center rounded-full bg-accent px-1 text-[10px] font-bold text-bg-page">
                  1
                </span>
              ) : null}
            </Button>
          </DropdownMenuPrimitive.Trigger>
          <DropdownMenuPrimitive.Portal>
            <DropdownMenuPrimitive.Content
              className="z-[100] min-w-[10rem] rounded-md border border-bg-modal bg-bg-modal p-1 shadow-lg"
              sideOffset={4}
            >
              {(
                [
                  ["all", "All"],
                  ["active", "Active Only"],
                  ["inactive", "Inactive Only"],
                ] as const
              ).map(([v, label]) => (
                <DropdownMenuPrimitive.Item
                  key={v}
                  className="cursor-pointer rounded px-3 py-2 text-sm text-fg-white outline-none hover:bg-bg-page"
                  onSelect={() => setStatusFilter(v)}
                >
                  {label}
                  {statusFilter === v ? " ✓" : ""}
                </DropdownMenuPrimitive.Item>
              ))}
            </DropdownMenuPrimitive.Content>
          </DropdownMenuPrimitive.Portal>
        </DropdownMenuPrimitive.Root>
        <Button type="button" className="ml-auto bg-accent text-bg-page hover:brightness-110" onClick={() => setAddOpen(true)}>
          Add Customer
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-hidden rounded-xl border border-bg-modal bg-bg-page">
        {emptyNoData ? (
          <div className="flex flex-col items-center justify-center gap-4 py-20 text-center">
            <UserRound className="h-14 w-14 text-fg-muted" aria-hidden />
            <p className="text-fg-muted">No customers yet. Add your first customer to get started.</p>
            <Button type="button" className="bg-accent text-bg-page hover:brightness-110" onClick={() => setAddOpen(true)}>
              Add Customer
            </Button>
          </div>
        ) : emptyFiltered ? (
          <div className="flex flex-col items-center justify-center gap-4 py-20 text-center">
            <p className="text-fg-muted">No customers match your search.</p>
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setSearch("");
                setStatusFilter("all");
              }}
            >
              Clear Search
            </Button>
          </div>
        ) : (
          <div className="h-full overflow-auto">
            <table className="w-full min-w-[900px] border-collapse text-left text-sm">
              <thead className="sticky top-0 z-10 border-b border-bg-modal bg-bg-card">
                <tr className="text-xs uppercase tracking-wide text-fg-muted">
                  <th className="px-4 py-3 font-medium">Customer</th>
                  <th className="px-4 py-3 font-medium">Phone</th>
                  <th className="px-4 py-3 font-medium">Email</th>
                  <th className="px-4 py-3 font-medium">Total Spend</th>
                  <th className="px-4 py-3 font-medium">Visits</th>
                  <th className="px-4 py-3 font-medium">Last Visit</th>
                  <th className="px-4 py-3 font-medium">Loyalty</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {loading
                  ? Array.from({ length: 8 }).map((_, i) => (
                      <tr key={i} className="border-b border-bg-modal/60">
                        {Array.from({ length: 9 }).map((__, j) => (
                          <td key={j} className="px-4 py-3">
                            <div className="h-4 animate-pulse rounded bg-bg-modal" />
                          </td>
                        ))}
                      </tr>
                    ))
                  : rows.map((c) => {
                      const nameAliases = customerNameAliases(c);
                      return (
                      <tr
                        key={c.id}
                        className={cn("border-b border-bg-modal/60", !c.is_active && "opacity-70")}
                      >
                        <td className="px-4 py-3">
                          <button
                            type="button"
                            className={cn(
                              "text-left font-medium hover:underline",
                              c.is_active ? "text-fg-white" : "text-fg-muted"
                            )}
                            onClick={() => openDetail(c.id)}
                          >
                            <span className="block">
                              {c.name}
                              {!c.is_active ? (
                                <span className="ml-2 text-xs font-normal text-fg-muted">(Inactive)</span>
                              ) : null}
                            </span>
                            {nameAliases.length > 0 ? (
                              <span className="mt-0.5 block text-xs font-normal text-fg-muted">
                                Also known as: {nameAliases.join(", ")}
                              </span>
                            ) : null}
                          </button>
                        </td>
                        <td className="px-4 py-3 text-fg-muted">{c.phone?.trim() ? c.phone : "—"}</td>
                        <td className="px-4 py-3 text-fg-muted">{c.email?.trim() ? c.email : "—"}</td>
                        <td className="px-4 py-3 text-fg-white">{formatMoney(currencySymbol, c.total_spend)}</td>
                        <td className="px-4 py-3">
                          <span className="text-fg-white">{c.visit_count}</span>
                          <span className="ml-1 text-fg-muted">visits</span>
                        </td>
                        <td className="px-4 py-3 text-fg-muted">{formatRelativeLastVisit(c.last_visit)}</td>
                        <td className="px-4 py-3">
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <span className="cursor-help text-fg-muted">
                                {c.loyalty_points} <span className="text-xs">pts</span>
                              </span>
                            </TooltipTrigger>
                            <TooltipContent>Loyalty redemption coming in a future version.</TooltipContent>
                          </Tooltip>
                        </td>
                        <td className="px-4 py-3">
                          {c.is_active ? (
                            <span className="rounded-full bg-fg-green/20 px-2 py-0.5 text-xs text-fg-green">Active</span>
                          ) : (
                            <span className="rounded-full bg-bg-modal px-2 py-0.5 text-xs text-fg-muted">Inactive</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-1">
                            {canCreateOrder ? (
                              <Button
                                type="button"
                                size="icon"
                                variant="ghost"
                                className="h-8 w-8 text-fg-muted hover:text-fg-white"
                                aria-label="Edit"
                                onClick={() => setEditCustomer(c)}
                              >
                                <Pencil className="h-4 w-4" />
                              </Button>
                            ) : null}
                            {canManageStaff ? (
                              <>
                                {c.is_active ? (
                                  <Button
                                    type="button"
                                    size="icon"
                                    variant="ghost"
                                    className="h-8 w-8 text-fg-muted hover:text-fg-red"
                                    aria-label="Deactivate"
                                    onClick={() => setConfirmDeactivate(c)}
                                  >
                                    <UserX className="h-4 w-4" />
                                  </Button>
                                ) : (
                                  <Button
                                    type="button"
                                    size="icon"
                                    variant="ghost"
                                    className="h-8 w-8 text-fg-muted hover:text-fg-green"
                                    aria-label="Reactivate"
                                    onClick={() => setConfirmReactivate(c)}
                                  >
                                    <UserCheck className="h-4 w-4" />
                                  </Button>
                                )}
                                <Button
                                  type="button"
                                  size="icon"
                                  variant="ghost"
                                  className="h-8 w-8 text-fg-muted hover:text-fg-red"
                                  aria-label="Delete customer"
                                  onClick={() => setConfirmDelete(c)}
                                >
                                  <Trash2 className="h-4 w-4" />
                                </Button>
                              </>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    );
                    })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {!emptyNoData && totalPages > 1 ? (
        <div className="flex flex-wrap items-center justify-center gap-3 text-sm text-fg-muted">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={page <= 1 || loading}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            <ChevronLeft className="h-4 w-4" aria-hidden />
            Previous
          </Button>
          <span>
            Page {page} of {totalPages}
          </span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={page >= totalPages || loading}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
          >
            Next
            <ChevronRight className="h-4 w-4" aria-hidden />
          </Button>
        </div>
      ) : null}

      {addOpen ? (
        <CustomerFormModal
          mode="add"
          token={token}
          customFieldDefs={customerCustomFields}
          onClose={() => setAddOpen(false)}
          onCreated={() => {
            setAddOpen(false);
            showSuccess("Customer profile created.");
            setPage(1);
            setSearch("");
            setListBump((b) => b + 1);
          }}
        />
      ) : null}

      {editCustomer ? (
        <CustomerFormModal
          mode="edit"
          token={token}
          customFieldDefs={customerCustomFields}
          initial={editCustomer}
          onClose={() => setEditCustomer(null)}
          onSaved={(c) => {
            upsertRowInList(c);
            setEditCustomer(null);
            showSuccess("Customer profile updated.");
            void fetchList();
          }}
        />
      ) : null}

      <Sheet open={detailOpen} onOpenChange={(o) => !o && closeDetail()}>
        <SheetContent className="z-[90] w-full max-w-xl overflow-y-auto border-l border-bg-modal bg-bg-card p-0">
          <div className="flex items-start justify-between border-b border-bg-modal p-5">
            <h2 className="text-lg font-semibold text-fg-yellow">Customer</h2>
            <Button type="button" size="icon" variant="ghost" className="shrink-0" aria-label="Close" onClick={closeDetail}>
              <X className="h-5 w-5" />
            </Button>
          </div>
          {detailLoading || !detailCustomer ? (
            <div className="p-8 text-center text-fg-muted">Loading…</div>
          ) : (
            <div className="space-y-6 p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 flex-1 gap-4">
                  <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-accent text-2xl font-bold text-bg-page">
                    {detailCustomer.name.trim().charAt(0).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-xl font-bold text-fg-white">{detailCustomer.name}</h3>
                      {detailCustomer.is_active ? (
                        <span className="rounded-full bg-fg-green/20 px-2 py-0.5 text-xs text-fg-green">Active</span>
                      ) : (
                        <span className="rounded-full bg-bg-modal px-2 py-0.5 text-xs text-fg-muted">Inactive</span>
                      )}
                    </div>
                    {detailCustomer.phone?.trim() ? (
                      <p className="mt-1 text-sm text-fg-muted">{detailCustomer.phone}</p>
                    ) : null}
                    {detailCustomer.email?.trim() ? (
                      <p className="mt-0.5 text-sm text-fg-muted">{detailCustomer.email}</p>
                    ) : null}
                    {detailCustomer.address?.trim() ? (
                      <p className="mt-1 text-sm text-fg-muted">{detailCustomer.address}</p>
                    ) : null}
                    {customerNameAliases(detailCustomer).length > 0 ? (
                      <p className="mt-2 text-sm text-fg-muted">
                        <span className="font-medium text-fg-white/80">Also known as: </span>
                        {customerNameAliases(detailCustomer).join(", ")}
                      </p>
                    ) : null}
                  </div>
                </div>
                <div className="flex shrink-0 gap-1">
                  {canCreateOrder ? (
                    <Button
                      type="button"
                      size="icon"
                      variant="secondary"
                      aria-label="Edit"
                      onClick={() => {
                        setEditCustomer(detailCustomer);
                      }}
                    >
                      <Pencil className="h-4 w-4" />
                    </Button>
                  ) : null}
                  {canManageStaff ? (
                    <>
                      {detailCustomer.is_active ? (
                        <Button
                          type="button"
                          size="icon"
                          variant="secondary"
                          aria-label="Deactivate"
                          onClick={() => setConfirmDeactivate(detailCustomer)}
                        >
                          <UserX className="h-4 w-4" />
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          size="icon"
                          variant="secondary"
                          aria-label="Reactivate"
                          onClick={() => setConfirmReactivate(detailCustomer)}
                        >
                          <UserCheck className="h-4 w-4" />
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="icon"
                        variant="secondary"
                        className="text-fg-red hover:text-fg-red"
                        aria-label="Delete customer"
                        onClick={() => setConfirmDelete(detailCustomer)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </>
                  ) : null}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-lg border border-bg-modal bg-bg-card p-3">
                  <Wallet className="h-5 w-5 text-accent" aria-hidden />
                  <p className="mt-2 text-lg font-semibold text-fg-white">
                    {formatMoney(currencySymbol, detailCustomer.total_spend)}
                  </p>
                  <p className="text-xs text-fg-muted">Total spend</p>
                </div>
                <div className="rounded-lg border border-bg-modal bg-bg-card p-3">
                  <Calendar className="h-5 w-5 text-fg-blue" aria-hidden />
                  <p className="mt-2 text-lg font-semibold text-fg-white">{detailCustomer.visit_count}</p>
                  <p className="text-xs text-fg-muted">Visits</p>
                </div>
                <div className="rounded-lg border border-bg-modal bg-bg-card p-3">
                  <Star className="h-5 w-5 text-fg-yellow" aria-hidden />
                  <p className="mt-2 text-lg font-semibold text-fg-white">{detailCustomer.loyalty_points}</p>
                  <p className="text-xs text-fg-muted">Redemption coming soon</p>
                </div>
                <div className="rounded-lg border border-bg-modal bg-bg-card p-3">
                  <Clock className="h-5 w-5 text-fg-green" aria-hidden />
                  <p className="mt-2 text-sm font-semibold text-fg-white">{formatDetailDate(detailCustomer.last_visit)}</p>
                  <p className="text-xs text-fg-muted">Last visit</p>
                </div>
              </div>

              <div>
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-sm font-semibold text-fg-yellow">Order History</h4>
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-fg-muted">
                    <input
                      type="checkbox"
                      checked={showVoided}
                      onChange={(e) => {
                        setShowVoided(e.target.checked);
                        setHistoryPage(1);
                      }}
                    />
                    Show voided
                  </label>
                </div>
                {historyLoading ? (
                  <p className="text-sm text-fg-muted">Loading history…</p>
                ) : historyRows.length === 0 ? (
                  <div className="flex flex-col items-center gap-2 py-10 text-center">
                    <Receipt className="h-10 w-10 text-fg-muted opacity-50" aria-hidden />
                    <p className="text-sm text-fg-muted">No order history yet.</p>
                  </div>
                ) : (
                  <>
                    <div className="space-y-2">
                      {historyRows.map((r) => (
                        <div
                          key={r.id}
                          className="flex flex-wrap items-center gap-2 rounded-lg border border-bg-modal bg-bg-page px-3 py-2 text-sm"
                        >
                          <button
                            type="button"
                            className="font-medium text-accent hover:underline"
                            onClick={() => navigate(`/receipts?receipt_id=${r.id}`)}
                          >
                            {r.receipt_number}
                          </button>
                          {r.status === "VOID" ? (
                            <span className="rounded bg-fg-red/20 px-1.5 py-0.5 text-xs text-fg-red">VOID</span>
                          ) : null}
                          <span className="text-fg-muted">{formatBilledRow(r.billed_at)}</span>
                          <span className={cn("rounded px-1.5 py-0.5 text-xs", orderTypeClass(r.order_type))}>
                            {r.order_type.replace("_", " ")}
                          </span>
                          <span
                            className={cn(
                              "rounded px-1.5 py-0.5 text-xs",
                              r.payment_status === "PAID" ? "bg-fg-green/20 text-fg-green" : "bg-fg-red/20 text-fg-red"
                            )}
                          >
                            {r.payment_status.replace("_", " ")}
                          </span>
                          <span className="text-fg-muted">{r.payment_mode_name ?? "—"}</span>
                          <span className="ml-auto font-medium text-fg-white">
                            {formatMoney(currencySymbol, r.total_amount)}
                          </span>
                        </div>
                      ))}
                    </div>
                    {historyTotalPages > 1 ? (
                      <div className="mt-3 flex items-center justify-center gap-2">
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={historyPage <= 1}
                          onClick={() => setHistoryPage((p) => Math.max(1, p - 1))}
                        >
                          Previous
                        </Button>
                        <span className="text-xs text-fg-muted">
                          {historyPage} / {historyTotalPages}
                        </span>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={historyPage >= historyTotalPages}
                          onClick={() => setHistoryPage((p) => Math.min(historyTotalPages, p + 1))}
                        >
                          Next
                        </Button>
                      </div>
                    ) : null}
                  </>
                )}
              </div>
            </div>
          )}
        </SheetContent>
      </Sheet>

      {confirmDeactivate ? (
        <ConfirmationModal
          open
          title="Deactivate Customer"
          description="This customer will be marked as inactive. Their profile and complete order history will be preserved. You can reactivate them at any time."
          destructive
          onCancel={() => setConfirmDeactivate(null)}
          onConfirm={async () => {
            const c = confirmDeactivate;
            setConfirmDeactivate(null);
            if (!token || !c) {
              return;
            }
            try {
              const updated = await apiPut<CustomerRow>(`/api/customers/${c.id}`, { is_active: false }, token);
              upsertRowInList(updated);
              showSuccess("Customer deactivated.");
              void fetchList();
            } catch (e) {
              showError(getApiErrorMessage(e, "Could not deactivate customer."));
            }
          }}
        />
      ) : null}

      {confirmReactivate ? (
        <ConfirmationModal
          open
          title="Reactivate Customer"
          description="This customer will be marked as active again."
          onCancel={() => setConfirmReactivate(null)}
          onConfirm={async () => {
            const c = confirmReactivate;
            setConfirmReactivate(null);
            if (!token || !c) {
              return;
            }
            try {
              const updated = await apiPut<CustomerRow>(`/api/customers/${c.id}`, { is_active: true }, token);
              upsertRowInList(updated);
              showSuccess("Customer reactivated.");
              void fetchList();
            } catch (e) {
              showError(getApiErrorMessage(e, "Could not reactivate customer."));
            }
          }}
        />
      ) : null}

      {confirmDelete ? (
        <ConfirmationModal
          open
          title="Delete Customer"
          description="This permanently removes the customer profile. Any open orders linked to this profile will be unlinked (orders and items are kept). Customers with one or more receipts cannot be deleted — deactivate them instead."
          destructive
          onCancel={() => setConfirmDelete(null)}
          onConfirm={async () => {
            const c = confirmDelete;
            setConfirmDelete(null);
            if (!token || !c) {
              return;
            }
            try {
              await apiDelete(`/api/customers/${c.id}`, token);
              removeCustomerFromList(c.id);
              showSuccess("Customer deleted.");
              void fetchList();
            } catch (e) {
              if (e instanceof ApiError && e.code === "CUSTOMER_HAS_RECEIPTS") {
                showError(e.message);
              } else {
                showError(getApiErrorMessage(e, "Could not delete customer."));
              }
            }
          }}
        />
      ) : null}
    </div>
  );
};

function CustomerFormModal({
  mode,
  token,
  customFieldDefs,
  initial,
  onClose,
  onCreated,
  onSaved,
}: {
  mode: "add" | "edit";
  token: string | null;
  customFieldDefs: CustomFieldDef[];
  initial?: CustomerRow;
  onClose: () => void;
  onCreated?: () => void;
  onSaved?: (c: CustomerRow) => void;
}): JSX.Element {
  const { showError } = useToast();
  const [name, setName] = useState(initial?.name ?? "");
  const [phone, setPhone] = useState(initial?.phone ?? "");
  const [email, setEmail] = useState(initial?.email ?? "");
  const [address, setAddress] = useState(initial?.address ?? "");
  const [phoneWarn, setPhoneWarn] = useState<string | null>(null);
  const [emailWarn, setEmailWarn] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [customValues, setCustomValues] = useState<Record<string, unknown>>(initial?.custom_fields ?? {});

  useEffect(() => {
    setName(initial?.name ?? "");
    setPhone(initial?.phone ?? "");
    setEmail(initial?.email ?? "");
    setAddress(initial?.address ?? "");
    setPhoneWarn(null);
    setEmailWarn(null);
    setCustomValues(initial?.custom_fields ?? {});
  }, [mode, initial?.id]);

  const debouncedPhone = useDebounced(phone, 400);
  const debouncedEmail = useDebounced(email, 400);

  const excludeId = initial?.id;

  useEffect(() => {
    if (!token || !debouncedPhone.trim() || !phoneFieldValid(debouncedPhone)) {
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
        if (
          res.in_use &&
          res.existing_customer_name &&
          (excludeId == null || res.existing_customer_id !== excludeId)
        ) {
          setPhoneWarn(`A customer with this phone number already exists: ${res.existing_customer_name}. Please verify before saving.`);
        } else {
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
  }, [token, debouncedPhone, excludeId]);

  useEffect(() => {
    if (!token || !debouncedEmail.trim() || !emailFieldValid(debouncedEmail)) {
      setEmailWarn(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const res = await apiGet<{ in_use: boolean; existing_customer_name?: string; existing_customer_id?: number }>(
          `/api/customers/check-email?email=${encodeURIComponent(debouncedEmail.trim())}`,
          token
        );
        if (cancelled) {
          return;
        }
        if (
          res.in_use &&
          res.existing_customer_name &&
          (excludeId == null || res.existing_customer_id !== excludeId)
        ) {
          setEmailWarn(`A customer with this email already exists: ${res.existing_customer_name}. Please verify before saving.`);
        } else {
          setEmailWarn(null);
        }
      } catch {
        if (!cancelled) {
          setEmailWarn(null);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, debouncedEmail, excludeId]);

  const nameOk = name.trim().length > 0;
  const phoneOk = phoneFieldValid(phone);
  const emailOk = emailFieldValid(email);
  const canSubmit = nameOk && phoneOk && emailOk && !saving;

  const submit = async (): Promise<void> => {
    if (!token || !canSubmit) {
      return;
    }
    setSaving(true);
    try {
      const body: Record<string, unknown> = {
        name: name.trim(),
        phone: phone.trim() ? normalizePhoneInput(phone) : null,
        email: email.trim() ? email.trim().toLowerCase() : null,
        address: address.trim() || null,
        custom_fields: normalizeCustomFieldValues(customFieldDefs, customValues),
      };
      if (mode === "add") {
        await apiPost<CustomerRow>("/api/customers", body, token);
        onCreated?.();
      } else if (initial) {
        const c = await apiPut<CustomerRow>(`/api/customers/${initial.id}`, body, token);
        onSaved?.(c);
      }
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
        <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-xl">
          <Dialog.Title className="text-lg font-semibold text-fg-white">
            {mode === "add" ? "Add New Customer" : `Edit Customer — ${initial?.name ?? ""}`}
          </Dialog.Title>
          <div className="mt-4 space-y-3">
            <div>
              <Label className="text-fg-muted">Full Name *</Label>
              <Input
                className="mt-1"
                placeholder="Customer full name."
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div>
              <Label className="text-fg-muted">Phone Number</Label>
              <Input
                className={cn("mt-1", phone.trim() && !phoneOk && "border-fg-red/60")}
                placeholder="Phone number (used for quick lookup at billing)."
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
              />
              {phone.trim() && !phoneOk ? (
                <p className="mt-1 text-xs text-fg-red">Enter at least 7 digits; optional leading +.</p>
              ) : null}
              {phoneWarn ? <p className="mt-1 text-xs text-fg-yellow">{phoneWarn}</p> : null}
            </div>
            <div>
              <Label className="text-fg-muted">Email</Label>
              <Input
                className={cn("mt-1", email.trim() && !emailOk && "border-fg-red/60")}
                placeholder="Email (optional)"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
              {email.trim() && !emailOk ? <p className="mt-1 text-xs text-fg-red">Invalid email format.</p> : null}
              {emailWarn ? <p className="mt-1 text-xs text-fg-yellow">{emailWarn}</p> : null}
            </div>
            <div>
              <Label className="text-fg-muted">Address</Label>
              <Input
                className="mt-1"
                placeholder="Delivery address or location."
                value={address}
                onChange={(e) => setAddress(e.target.value)}
              />
            </div>
            {customFieldDefs.length > 0 ? (
              <div className="space-y-2 rounded border border-bg-modal/70 p-3">
                <p className="text-xs uppercase tracking-wide text-fg-muted">Additional fields</p>
                {customFieldDefs.map((f) => (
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
                          onChange={(e) => setCustomValues((prev) => ({ ...prev, [f.field_name]: e.target.checked }))}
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
                            [f.field_name]: f.field_type === "NUMBER" ? Number.parseFloat(e.target.value) : e.target.value,
                          }))
                        }
                      />
                    )}
                  </div>
                ))}
              </div>
            ) : null}
          </div>
          <div className="mt-6 flex gap-2">
            <Button type="button" variant="secondary" className="flex-1" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="button"
              className="flex-1 bg-accent text-bg-page hover:brightness-110"
              disabled={!canSubmit}
              onClick={() => void submit()}
            >
              {saving ? "Saving…" : mode === "add" ? "Create Customer" : "Save Changes"}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
