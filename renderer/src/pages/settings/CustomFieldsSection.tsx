import { useCallback, useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { Label } from "@renderer/components/ui/label";
import { ConfirmationModal } from "@renderer/components/modals/ConfirmationModal";
import { ToggleSwitch } from "@renderer/components/forms/ToggleSwitch";
import { SettingsSectionShell } from "@renderer/pages/settings/SettingsSectionShell";
import { ApiError, apiDelete, apiGet, apiPost, apiPut, getApiErrorMessage } from "@renderer/lib/api";
import type { CustomFieldDef, CustomFieldAppliesTo, CustomFieldType } from "@renderer/lib/custom-fields";
import { useToast } from "@renderer/hooks/useToast";
import { useAuthStore } from "@renderer/stores/auth-store";

const typeBadgeCls = (t: CustomFieldType): string =>
  t === "TEXT"
    ? "bg-fg-blue/20 text-fg-blue"
    : t === "NUMBER"
      ? "bg-fg-green/20 text-fg-green"
      : t === "DATE"
        ? "bg-fg-yellow/20 text-fg-yellow"
        : "bg-bg-modal text-fg-muted";

export const CustomFieldsSection = (): JSX.Element => {
  const token = useAuthStore((s) => s.token);
  const { showSuccess, showError } = useToast();
  const [rows, setRows] = useState<CustomFieldDef[]>([]);
  const [loading, setLoading] = useState(true);
  const [edit, setEdit] = useState<CustomFieldDef | null>(null);
  const [openAdd, setOpenAdd] = useState(false);
  const [del, setDel] = useState<CustomFieldDef | null>(null);

  const load = useCallback(async (): Promise<void> => {
    if (!token) {
      return;
    }
    setLoading(true);
    try {
      const data = await apiGet<CustomFieldDef[]>("/api/settings/custom-fields?include_inactive=1", token);
      setRows(Array.isArray(data) ? data : []);
    } catch (e) {
      showError(getApiErrorMessage(e, "Could not load custom fields."));
    } finally {
      setLoading(false);
    }
  }, [token, showError]);

  useEffect(() => {
    void load();
  }, [load]);

  const toggleActive = async (r: CustomFieldDef, on: boolean): Promise<void> => {
    if (!token) {
      return;
    }
    try {
      await apiPut(`/api/settings/custom-fields/${r.id}`, { is_active: on ? 1 : 0 }, token);
      setRows((prev) => prev.map((x) => (x.id === r.id ? { ...x, is_active: on ? 1 : 0 } : x)));
    } catch (e) {
      showError(getApiErrorMessage(e, "Could not update field."));
    }
  };

  return (
    <SettingsSectionShell
      title="Custom Fields"
      description="Add dynamic fields for order and customer capture forms."
    >
      <div className="mb-4 flex justify-end">
        <Button type="button" onClick={() => setOpenAdd(true)}>
          <Plus className="mr-1.5 h-4 w-4" />
          Add Custom Field
        </Button>
      </div>
      {loading ? (
        <div className="h-20 animate-pulse rounded bg-bg-modal" />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-bg-modal bg-bg-card">
          <table className="min-w-full text-sm">
            <thead className="border-b border-bg-modal bg-bg-page/40 text-left text-fg-muted">
              <tr>
                <th className="px-3 py-2">Field name</th>
                <th className="px-3 py-2">Field type</th>
                <th className="px-3 py-2">Applies to</th>
                <th className="px-3 py-2">Required</th>
                <th className="px-3 py-2">Active</th>
                <th className="px-3 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-b border-bg-modal/60">
                  <td className="px-3 py-2 text-fg-white">{r.field_name}</td>
                  <td className="px-3 py-2">
                    <span className={`rounded px-2 py-0.5 text-xs ${typeBadgeCls(r.field_type)}`}>{r.field_type}</span>
                  </td>
                  <td className="px-3 py-2">
                    <span className={`rounded px-2 py-0.5 text-xs ${r.applies_to === "ORDER" ? "bg-accent/20 text-accent" : "bg-fg-blue/20 text-fg-blue"}`}>
                      {r.applies_to}
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    {r.is_required === 1 ? (
                      <span className="rounded bg-fg-red/20 px-2 py-0.5 text-xs text-fg-red">Required</span>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="px-3 py-2">
                    <ToggleSwitch
                      id={`cf-${r.id}`}
                      label=""
                      checked={r.is_active === 1}
                      onCheckedChange={(on) => void toggleActive(r, on)}
                    />
                  </td>
                  <td className="px-3 py-2 text-right">
                    <div className="inline-flex gap-2">
                      <Button type="button" size="sm" variant="secondary" onClick={() => setEdit(r)}>
                        <Pencil className="h-4 w-4" />
                      </Button>
                      <Button type="button" size="sm" variant="secondary" onClick={() => setDel(r)}>
                        <Trash2 className="h-4 w-4 text-fg-red" />
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {openAdd ? (
        <CustomFieldEditor
          token={token}
          onClose={() => setOpenAdd(false)}
          onSaved={() => {
            setOpenAdd(false);
            void load();
            showSuccess("Custom field created.");
          }}
          showError={showError}
        />
      ) : null}
      {edit ? (
        <CustomFieldEditor
          token={token}
          initial={edit}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null);
            void load();
            showSuccess("Custom field updated.");
          }}
          showError={showError}
        />
      ) : null}

      <ConfirmationModal
        open={del != null}
        title="Delete Custom Field"
        description="This custom field will be permanently removed."
        destructive
        onCancel={() => setDel(null)}
        onConfirm={async () => {
          const row = del;
          setDel(null);
          if (!row || !token) {
            return;
          }
          try {
            await apiDelete(`/api/settings/custom-fields/${row.id}`, token);
            showSuccess("Custom field deleted.");
            void load();
          } catch (e) {
            if (e instanceof ApiError) {
              showError(e.message);
            } else {
              showError("Could not delete custom field.");
            }
          }
        }}
      />
    </SettingsSectionShell>
  );
};

function CustomFieldEditor({
  token,
  initial,
  onClose,
  onSaved,
  showError,
}: {
  token: string | null;
  initial?: CustomFieldDef;
  onClose: () => void;
  onSaved: () => void;
  showError: (m: string) => void;
}): JSX.Element {
  const [fieldName, setFieldName] = useState(initial?.field_name ?? "");
  const [fieldType, setFieldType] = useState<CustomFieldType>(initial?.field_type ?? "TEXT");
  const [appliesTo, setAppliesTo] = useState<CustomFieldAppliesTo>(initial?.applies_to ?? "ORDER");
  const [isRequired, setIsRequired] = useState(initial?.is_required === 1);
  const [isActive, setIsActive] = useState(initial?.is_active !== 0);
  const [saving, setSaving] = useState(false);

  const submit = async (): Promise<void> => {
    if (!token) {
      return;
    }
    if (!fieldName.trim()) {
      showError("Field name is required.");
      return;
    }
    setSaving(true);
    try {
      const payload = {
        field_name: fieldName.trim(),
        field_type: fieldType,
        applies_to: appliesTo,
        is_required: isRequired ? 1 : 0,
        is_active: isActive ? 1 : 0,
      };
      if (initial) {
        await apiPut(`/api/settings/custom-fields/${initial.id}`, payload, token);
      } else {
        await apiPost("/api/settings/custom-fields", payload, token);
      }
      onSaved();
    } catch (e) {
      showError(getApiErrorMessage(e, "Could not save custom field."));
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
            {initial ? "Edit Custom Field" : "Add Custom Field"}
          </Dialog.Title>
          <div className="mt-4 space-y-3">
            <div>
              <Label>Field Name</Label>
              <Input
                className="mt-1"
                placeholder="e.g. Delivery Instructions, Allergy Notes, Birthday"
                value={fieldName}
                onChange={(e) => setFieldName(e.target.value)}
              />
            </div>
            <div>
              <Label>Field Type</Label>
              <select
                className="mt-1 w-full rounded-md border border-bg-modal bg-bg-card px-3 py-2 text-sm"
                value={fieldType}
                onChange={(e) => setFieldType(e.target.value as CustomFieldType)}
              >
                <option value="TEXT">Text</option>
                <option value="NUMBER">Number</option>
                <option value="DATE">Date</option>
                <option value="BOOLEAN">Boolean</option>
              </select>
            </div>
            <div>
              <Label>Applies To</Label>
              <select
                className="mt-1 w-full rounded-md border border-bg-modal bg-bg-card px-3 py-2 text-sm"
                value={appliesTo}
                onChange={(e) => setAppliesTo(e.target.value as CustomFieldAppliesTo)}
              >
                <option value="ORDER">Order</option>
                <option value="CUSTOMER">Customer</option>
              </select>
            </div>
            <ToggleSwitch id="cf-required" label="Required" checked={isRequired} onCheckedChange={setIsRequired} />
            <ToggleSwitch id="cf-active" label="Active" checked={isActive} onCheckedChange={setIsActive} />
          </div>
          <div className="mt-6 flex gap-2">
            <Button type="button" variant="secondary" className="flex-1" onClick={onClose}>
              Cancel
            </Button>
            <Button type="button" className="flex-1" disabled={saving} onClick={() => void submit()}>
              {saving ? "Saving..." : "Save"}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
