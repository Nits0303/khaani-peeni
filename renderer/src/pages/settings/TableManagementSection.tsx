import { useCallback, useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Pencil, Plus, Table2, Trash2, Users } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Badge } from "@renderer/components/ui/badge";
import { ConfirmationModal } from "@renderer/components/modals/ConfirmationModal";
import { InfoModal } from "@renderer/components/modals/InfoModal";
import { TextInput } from "@renderer/components/forms/TextInput";
import { NumberInput } from "@renderer/components/forms/NumberInput";
import { SettingsSectionShell } from "@renderer/pages/settings/SettingsSectionShell";
import { ApiError, apiDelete, apiGet, apiPost, apiPut } from "@renderer/lib/api";
import { useToast } from "@renderer/hooks/useToast";
import { useAuthStore } from "@renderer/stores/auth-store";
import { cn } from "@renderer/lib/utils";

export interface TableListRow {
  id: number;
  name: string;
  seats: number;
  isActive: boolean;
  isOccupied: boolean;
  deleteScenario: "hard" | "soft" | "blocked";
}

export const TableManagementSection = (): JSX.Element => {
  const token = useAuthStore((s) => s.token);
  const { showSuccess, showError } = useToast();

  const [tables, setTables] = useState<TableListRow[]>([]);
  const [loading, setLoading] = useState(true);

  const [addModalOpen, setAddModalOpen] = useState(false);
  const [addName, setAddName] = useState("");
  const [addSeats, setAddSeats] = useState("4");
  const [addNameErr, setAddNameErr] = useState<string | undefined>();
  const [adding, setAdding] = useState(false);

  const [editing, setEditing] = useState<TableListRow | null>(null);
  const [editName, setEditName] = useState("");
  const [editSeats, setEditSeats] = useState("");
  const [editNameErr, setEditNameErr] = useState<string | undefined>();
  const [savingEdit, setSavingEdit] = useState(false);

  const [deleteConfirmRow, setDeleteConfirmRow] = useState<TableListRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [blockedOpen, setBlockedOpen] = useState(false);
  const deleteCancelledRef = useRef(false);

  const loadTables = useCallback(async (): Promise<void> => {
    if (!token) {
      return;
    }
    setLoading(true);
    try {
      const list = await apiGet<TableListRow[]>("/api/tables", token);
      setTables(list);
    } catch {
      showError("Failed to load tables.");
    } finally {
      setLoading(false);
    }
  }, [token, showError]);

  useEffect(() => {
    void loadTables();
  }, [loadTables]);

  const openAddModal = (): void => {
    setAddNameErr(undefined);
    setAddName("");
    setAddSeats("4");
    setAddModalOpen(true);
  };

  const closeAddModal = (): void => {
    setAddModalOpen(false);
    setAddNameErr(undefined);
  };

  const openEdit = (row: TableListRow): void => {
    setEditing(row);
    setEditName(row.name);
    setEditSeats(String(row.seats));
    setEditNameErr(undefined);
  };

  const closeEdit = (): void => {
    setEditing(null);
    setEditNameErr(undefined);
  };

  const onAddTable = async (): Promise<void> => {
    setAddNameErr(undefined);
    const name = addName.trim();
    if (!name) {
      setAddNameErr("Table name is required.");
      return;
    }
    const seats = Number.parseInt(addSeats, 10);
    if (!Number.isFinite(seats) || seats < 1 || seats > 50) {
      showError("Seats must be between 1 and 50.");
      return;
    }
    if (!token) {
      return;
    }
    setAdding(true);
    try {
      const created = await apiPost<TableListRow>("/api/tables", { name, seats }, token);
      setTables((prev) => [...prev, created]);
      showSuccess("Table added successfully.");
      closeAddModal();
    } catch {
      showError("Could not add table. Please try again.");
    } finally {
      setAdding(false);
    }
  };

  const onSaveEdit = async (): Promise<void> => {
    if (!editing || !token) {
      return;
    }
    setEditNameErr(undefined);
    const name = editName.trim();
    if (!name) {
      setEditNameErr("Table name is required.");
      return;
    }
    const seats = Number.parseInt(editSeats, 10);
    if (!Number.isFinite(seats) || seats < 1 || seats > 50) {
      showError("Seats must be between 1 and 50.");
      return;
    }
    setSavingEdit(true);
    try {
      const updated = await apiPut<TableListRow>(`/api/tables/${editing.id}`, { name, seats }, token);
      setTables((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
      showSuccess("Table updated successfully.");
      closeEdit();
    } catch {
      showError("Could not update table. Please try again.");
    } finally {
      setSavingEdit(false);
    }
  };

  /** Close edit before delete confirmation; keep edit open when delete is blocked. */
  const onDeleteFromEditModal = (): void => {
    if (!editing) {
      return;
    }
    const row = tables.find((t) => t.id === editing.id) ?? editing;
    if (row.deleteScenario === "blocked") {
      setBlockedOpen(true);
      return;
    }
    closeEdit();
    setDeleteConfirmRow(row);
  };

  const onConfirmDelete = async (): Promise<void> => {
    if (!deleteConfirmRow || !token) {
      return;
    }
    deleteCancelledRef.current = false;
    const rowId = deleteConfirmRow.id;
    setDeleting(true);
    try {
      const res = await apiDelete<{ outcome: "deleted" | "disabled" }>(`/api/tables/${rowId}`, token);
      if (deleteCancelledRef.current) {
        return;
      }
      if (res.outcome === "deleted") {
        setTables((prev) => prev.filter((t) => t.id !== rowId));
        showSuccess("Table deleted.");
      } else {
        setTables((prev) =>
          prev.map((t) =>
            t.id === rowId ? { ...t, isActive: false, deleteScenario: "soft" as const } : t
          )
        );
        showSuccess("Table disabled.");
      }
      setDeleteConfirmRow(null);
    } catch (e) {
      if (deleteCancelledRef.current) {
        return;
      }
      if (e instanceof ApiError && e.code === "TABLE_HAS_ACTIVE_ORDERS") {
        setDeleteConfirmRow(null);
        setBlockedOpen(true);
      } else {
        showError("Could not remove table. Please try again.");
      }
    } finally {
      setDeleting(false);
    }
  };

  const deleteTitle = deleteConfirmRow?.deleteScenario === "soft" ? "Disable Table" : "Delete Table";
  const deleteDescription =
    deleteConfirmRow?.deleteScenario === "soft"
      ? "This table has historical order records and cannot be permanently deleted. It will be disabled and hidden from the Orders module. All historical records referencing this table will be preserved."
      : "This table has no order history. It will be permanently deleted and cannot be recovered.";

  return (
    <SettingsSectionShell
      title="Table Management"
      description="Create and maintain physical tables. Tables appear in the Orders module for dine-in outlets."
      titleAction={
        <Button
          type="button"
          size="icon"
          className="h-10 w-10 shrink-0 rounded-full bg-accent text-fg-white hover:brightness-110"
          aria-label="Add table"
          title="Add table"
          onClick={openAddModal}
        >
          <Plus className="h-5 w-5" strokeWidth={2.5} />
        </Button>
      }
    >
      {loading ? (
        <div className="space-y-3">
          <div className="h-16 animate-pulse rounded-lg bg-bg-modal" />
          <div className="h-16 animate-pulse rounded-lg bg-bg-modal" />
        </div>
      ) : tables.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-bg-modal py-12">
          <Table2 className="mb-2 h-10 w-10 text-fg-muted" aria-hidden />
          <p className="max-w-sm text-center text-sm text-fg-muted">
            No tables created yet. Use the add button above to create your first table.
          </p>
        </div>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {tables.map((t) => (
            <li
              key={t.id}
              className={cn(
                "flex flex-col gap-3 rounded-lg border border-bg-modal bg-bg-card p-4",
                !t.isActive && "opacity-60"
              )}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-medium text-fg-white">{t.name}</p>
                  <p className="mt-1 flex items-center gap-1 text-sm text-fg-muted">
                    <Users className="h-4 w-4" aria-hidden />
                    {t.seats} seats
                  </p>
                </div>
                <Badge variant={t.isActive ? "success" : "secondary"} className="shrink-0 border-0">
                  {t.isActive ? "Active" : "Disabled"}
                </Badge>
              </div>
              <Button type="button" variant="secondary" size="sm" className="w-full gap-1 sm:w-auto" onClick={() => openEdit(t)}>
                <Pencil className="h-3.5 w-3.5" />
                Edit
              </Button>
            </li>
          ))}
        </ul>
      )}

      <Dialog.Root open={addModalOpen} onOpenChange={(o) => !o && closeAddModal()}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-xl focus:outline-none">
            <Dialog.Title className="text-lg font-semibold text-fg-white">Add Table</Dialog.Title>
            <p className="mt-1 text-sm text-fg-muted">Create a new table for the floor plan.</p>
            <div className="mt-4 space-y-4">
              <TextInput
                id="add-table-name"
                label="Table Name"
                placeholder="e.g. Table 1, Table A, Window Seat"
                value={addName}
                onChange={(e) => setAddName(e.target.value)}
                error={addNameErr}
              />
              <NumberInput
                id="add-table-seats"
                label="Seats"
                min={1}
                max={50}
                value={addSeats}
                onChange={(e) => setAddSeats(e.target.value)}
              />
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={closeAddModal}>
                Cancel
              </Button>
              <Button
                type="button"
                className="bg-accent text-fg-white hover:brightness-110"
                disabled={adding}
                onClick={() => void onAddTable()}
              >
                Add Table
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root open={Boolean(editing)} onOpenChange={(o) => !o && closeEdit()}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-xl focus:outline-none">
            <Dialog.Title className="text-lg font-semibold text-fg-white">Edit Table</Dialog.Title>
            <div className="mt-4 space-y-4">
              <TextInput
                id="edit-table-name"
                label="Table Name"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                error={editNameErr}
              />
              <p className="text-xs text-fg-muted">
                Renaming this table will not affect historical receipts and orders. They will continue to show the
                table name as it was at the time of the transaction.
              </p>
              <NumberInput
                id="edit-table-seats"
                label="Seats"
                min={1}
                max={50}
                value={editSeats}
                onChange={(e) => setEditSeats(e.target.value)}
              />
            </div>
            <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="gap-1.5 self-start text-fg-red hover:bg-fg-red/10 hover:text-fg-red"
                disabled={savingEdit}
                onClick={onDeleteFromEditModal}
              >
                <Trash2 className="h-4 w-4" />
                Delete table
              </Button>
              <div className="flex justify-end gap-2 sm:ml-auto">
                <Button type="button" variant="secondary" onClick={closeEdit}>
                  Cancel
                </Button>
                <Button type="button" disabled={savingEdit} onClick={() => void onSaveEdit()}>
                  Save Changes
                </Button>
              </div>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <ConfirmationModal
        open={Boolean(deleteConfirmRow)}
        title={deleteTitle}
        description={deleteDescription}
        destructive
        confirmDisabled={deleting}
        onCancel={() => {
          deleteCancelledRef.current = true;
          setDeleteConfirmRow(null);
          setDeleting(false);
        }}
        onConfirm={() => void onConfirmDelete()}
      />

      <InfoModal
        open={blockedOpen}
        title="Cannot delete table"
        message="This table cannot be deleted because it has active orders in progress. Please complete or cancel all active orders on this table before deleting it."
        onClose={() => setBlockedOpen(false)}
      />
    </SettingsSectionShell>
  );
};
