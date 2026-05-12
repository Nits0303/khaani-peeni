import { useEffect, useState } from "react";
import { ArrowRightLeft, Lock, Pencil } from "lucide-react";
import { useNavigate } from "react-router-dom";
import * as Dialog from "@radix-ui/react-dialog";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { apiDelete, apiGet, apiPost, apiPut, getApiErrorMessage } from "@renderer/lib/api";
import { useAuthStore } from "@renderer/stores/auth-store";
import { useUIStore } from "@renderer/stores/ui-store";

type BranchRow = {
  id: string;
  name: string;
  code: string;
  address?: string | null;
  phone?: string | null;
  email?: string | null;
  targetSales: number;
  isActive: number;
  staff_count: number;
  receipt_count: number;
};

export const BranchManagementSection = (): JSX.Element => {
  const navigate = useNavigate();
  const token = useAuthStore((s) => s.token);
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const branchId = useAuthStore((s) => s.branchId);
  const branchName = useAuthStore((s) => s.branchName);
  const branchCode = useAuthStore((s) => s.branchCode);
  const addToast = useUIStore((s) => s.addToast);
  const [rows, setRows] = useState<BranchRow[]>([]);
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [editingBranchId, setEditingBranchId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editCode, setEditCode] = useState("");
  const [editAddress, setEditAddress] = useState("");

  const canUse = isSuperAdmin;

  const load = async (): Promise<void> => {
    if (!token || !canUse) return;
    const data = await apiGet<{ branches: BranchRow[] }>("/api/branches", token);
    setRows(data.branches ?? []);
  };

  useEffect(() => {
    void load();
  }, [token, canUse]);

  const create = async (): Promise<void> => {
    if (!token) return;
    setBusy(true);
    try {
      await apiPost("/api/branches", { name, code }, token);
      setName("");
      setCode("");
      await load();
      addToast("success", "Branch created successfully.");
    } catch (e) {
      addToast("error", getApiErrorMessage(e, "Could not create branch."));
    } finally {
      setBusy(false);
    }
  };

  const toggleActive = async (row: BranchRow): Promise<void> => {
    if (!token) return;
    setBusy(true);
    try {
      const endpoint = row.isActive === 1 ? `/api/branches/${row.id}/deactivate` : `/api/branches/${row.id}/activate`;
      await apiPut(endpoint, {}, token);
      await load();
    } catch (e) {
      addToast("error", getApiErrorMessage(e, "Could not update branch state."));
    } finally {
      setBusy(false);
    }
  };

  const deleteBranch = async (row: BranchRow): Promise<void> => {
    if (!token) return;
    const confirmed = window.confirm(
      `Delete branch "${row.name}" (${row.code})?\n\nThis action is permanent and only allowed for branches with zero receipts.`
    );
    if (!confirmed) {
      return;
    }
    setBusy(true);
    try {
      await apiDelete(`/api/branches/${row.id}`, token);
      await load();
      addToast("success", `Branch "${row.name}" (${row.code}) deleted.`);
    } catch (e) {
      addToast("error", getApiErrorMessage(e, "Could not delete branch."));
    } finally {
      setBusy(false);
    }
  };

  const openEdit = (row: BranchRow): void => {
    setEditingBranchId(row.id);
    setEditName(row.name ?? "");
    setEditCode(row.code ?? "");
    setEditAddress(row.address ?? "");
    setEditOpen(true);
  };

  const saveEdit = async (): Promise<void> => {
    if (!token || !editingBranchId) return;
    const nextName = editName.trim();
    const nextCode = editCode.trim().toUpperCase();
    if (!nextName || !nextCode) {
      addToast("error", "Branch name and code are required.");
      return;
    }
    setBusy(true);
    try {
      await apiPut(
        `/api/branches/${editingBranchId}`,
        {
          name: nextName,
          code: nextCode,
          address: editAddress.trim() || null,
        },
        token
      );
      setEditOpen(false);
      setEditingBranchId(null);
      await load();
      addToast("success", "Branch updated successfully.");
    } catch (e) {
      addToast("error", getApiErrorMessage(e, "Could not update branch."));
    } finally {
      setBusy(false);
    }
  };

  const switchTo = async (target: string | null): Promise<void> => {
    if (!token) return;
    setBusy(true);
    try {
      const next = await apiPost<{ token: string; user: { id: number; name: string; username: string; roleName: string; roleId: number; branchId?: string | null; branchCode?: string | null; branchName?: string | null; isSuperAdmin?: boolean }; permissions: string[] }>(
        "/api/auth/switch-branch",
        { target_branch_id: target },
        token
      );
      // Resolve final server-side context before navigation to avoid silent fallback to global mode.
      const me = await apiGet<{
        user: { id: number; name: string; username: string; roleName: string; roleId: number; branchId?: string | null; branchCode?: string | null; branchName?: string | null; isSuperAdmin?: boolean };
        permissions: string[];
      }>("/api/auth/me", next.token);
      useAuthStore.getState().switchBranchContext({
        token: next.token,
        user: me.user,
        permissions: me.permissions,
      });
      addToast(
        "success",
        target ? `Switched to ${me.user.branchName ?? "selected branch"}.` : "Switched to global branch management mode."
      );
      navigate(target ? "/" : "/settings/branches", { replace: true });
    } catch (e) {
      addToast("error", getApiErrorMessage(e, "Could not switch branch context."));
    } finally {
      setBusy(false);
    }
  };

  if (!canUse) {
    return (
      <div className="rounded-xl border border-bg-modal bg-bg-card p-6">
        <p className="flex items-center gap-2 text-sm text-fg-muted">
          <Lock className="h-4 w-4" />
          This section is only accessible to the system administrator.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-bg-modal bg-bg-card p-5">
        <h2 className="text-base font-semibold text-fg-white">Current Branch Context</h2>
        <p className="mt-2 text-sm text-fg-muted">
          {branchId
            ? `You are currently operating in ${branchName ?? "Unknown Branch"}${branchCode ? ` (${branchCode})` : ""}.`
            : "You are currently in Global Branch Management mode."}
        </p>
      </div>
      <div className="rounded-xl border border-bg-modal bg-bg-card p-5">
        <h2 className="text-lg font-semibold text-fg-white">Branch Management</h2>
        <p className="mt-1 text-sm text-fg-muted">Create and manage branch contexts.</p>
        <div className="mt-4 grid gap-3 md:grid-cols-3">
          <Input placeholder="Branch Name" value={name} onChange={(e) => setName(e.target.value)} />
          <Input placeholder="Code (e.g. AMD)" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} />
          <Button disabled={!name.trim() || !code.trim() || busy} onClick={() => void create()}>Create New Branch</Button>
        </div>
      </div>
      <div className="rounded-xl border border-bg-modal bg-bg-card p-5">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-fg-muted">
              <th className="py-2">Branch</th>
              <th className="py-2">Code</th>
              <th className="py-2">Staff</th>
              <th className="py-2">Status</th>
              <th className="py-2">Actions</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className="border-t border-bg-modal/80">
                <td className="py-3">
                  <div className="font-medium text-fg-white">{row.name}</div>
                  <div className="text-xs text-fg-muted">{row.address || "No address"}</div>
                  {branchId === row.id ? (
                    <div className="mt-1 inline-flex rounded bg-fg-green/20 px-2 py-0.5 text-[10px] font-semibold text-fg-green">
                      Active Context
                    </div>
                  ) : null}
                </td>
                <td className="py-3">
                  <span className="rounded bg-fg-blue/25 px-2 py-1 text-[10px] font-semibold text-fg-blue">{row.code}</span>
                </td>
                <td className="py-3 text-fg-muted">{row.staff_count}</td>
                <td className="py-3">
                  <span className={row.isActive === 1 ? "text-fg-green" : "text-fg-red"}>{row.isActive === 1 ? "Active" : "Inactive"}</span>
                </td>
                <td className="py-3">
                  <div className="flex w-full items-center gap-2">
                    <Button size="sm" variant="secondary" disabled={busy} onClick={() => openEdit(row)}>
                      <Pencil className="mr-1 h-3 w-3" /> Edit
                    </Button>
                    {row.receipt_count === 0 ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy || branchId === row.id}
                        onClick={() => void deleteBranch(row)}
                      >
                        Delete
                      </Button>
                    ) : (
                      <Button size="sm" variant="secondary" disabled={busy} onClick={() => void toggleActive(row)}>
                        {row.isActive === 1 ? "Deactivate" : "Activate"}
                      </Button>
                    )}
                    <div className="ml-auto">
                      <Button
                        size="sm"
                        disabled={busy || row.isActive !== 1 || branchId === row.id}
                        onClick={() => void switchTo(String(row.id))}
                      >
                        <ArrowRightLeft className="mr-1 h-3 w-3" /> {branchId === row.id ? "Current" : "Switch"}
                      </Button>
                    </div>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="text-xs text-fg-muted">Global Mode: <button className="underline" type="button" onClick={() => void switchTo(null)}>Switch to global branch management mode</button></div>

      <Dialog.Root open={editOpen} onOpenChange={setEditOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-bg-modal bg-bg-card p-6 shadow-xl">
            <Dialog.Title className="text-lg font-semibold text-fg-white">Edit Branch</Dialog.Title>
            <div className="mt-4 space-y-3">
              <Input placeholder="Branch Name" value={editName} onChange={(e) => setEditName(e.target.value)} />
              <Input
                placeholder="Code (e.g. AMD)"
                maxLength={6}
                value={editCode}
                onChange={(e) => setEditCode(e.target.value.toUpperCase())}
              />
              <Input placeholder="Address" value={editAddress} onChange={(e) => setEditAddress(e.target.value)} />
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <Button type="button" variant="secondary" disabled={busy} onClick={() => setEditOpen(false)}>
                Cancel
              </Button>
              <Button type="button" disabled={busy || !editName.trim() || !editCode.trim()} onClick={() => void saveEdit()}>
                Save
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
};
