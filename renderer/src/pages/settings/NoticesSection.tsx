import { useCallback, useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Pin, Plus, Trash2 } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { Label } from "@renderer/components/ui/label";
import { DateTimePicker } from "@renderer/components/ui/date-picker";
import { ConfirmationModal } from "@renderer/components/modals/ConfirmationModal";
import { SettingsSectionShell } from "@renderer/pages/settings/SettingsSectionShell";
import { ApiError, apiDelete, apiGet, apiPost, apiPut, getApiErrorMessage } from "@renderer/lib/api";
import { useToast } from "@renderer/hooks/useToast";
import { useAuthStore } from "@renderer/stores/auth-store";

type NoticePriority = "LOW" | "NORMAL" | "HIGH" | "URGENT";
type NoticeRow = {
  id: number;
  title: string;
  body: string;
  priority: NoticePriority;
  visible_to_roles: number[];
  is_pinned: boolean;
  expires_at: string | null;
  created_at: string;
};
type RoleRow = { id: number; name: string };

const badgeCls = (p: NoticePriority): string =>
  p === "LOW"
    ? "bg-bg-modal text-fg-muted"
    : p === "NORMAL"
      ? "bg-fg-blue/20 text-fg-blue"
      : p === "HIGH"
        ? "bg-fg-yellow/20 text-fg-yellow"
        : "bg-fg-red/20 text-fg-red";

export const NoticesSection = (): JSX.Element => {
  const token = useAuthStore((s) => s.token);
  const { showSuccess, showError } = useToast();
  const [rows, setRows] = useState<NoticeRow[]>([]);
  const [roles, setRoles] = useState<RoleRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [edit, setEdit] = useState<NoticeRow | null>(null);
  const [openAdd, setOpenAdd] = useState(false);
  const [del, setDel] = useState<NoticeRow | null>(null);

  const load = useCallback(async (): Promise<void> => {
    if (!token) {
      return;
    }
    setLoading(true);
    try {
      const [n, r] = await Promise.all([
        apiGet<{ notices: NoticeRow[] }>("/api/notices?include_all=1", token),
        apiGet<{ roles: RoleRow[] }>("/api/roles", token),
      ]);
      setRows(n.notices ?? []);
      setRoles(Array.isArray(r.roles) ? r.roles : []);
    } catch (e) {
      showError(getApiErrorMessage(e, "Could not load notices."));
    } finally {
      setLoading(false);
    }
  }, [token, showError]);

  useEffect(() => {
    void load();
  }, [load]);

  const roleNameById = useMemo(() => {
    const m = new Map<number, string>();
    for (const r of roles) {
      m.set(r.id, r.name);
    }
    return m;
  }, [roles]);

  return (
    <SettingsSectionShell
      title="Notices"
      description="Post announcements to selected role(s). Pinned notices always appear first on the dashboard."
    >
      <div className="mb-4 flex justify-end">
        <Button type="button" onClick={() => setOpenAdd(true)}>
          <Plus className="mr-1.5 h-4 w-4" />
          Add Notice
        </Button>
      </div>
      {loading ? (
        <div className="h-20 animate-pulse rounded bg-bg-modal" />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-bg-modal bg-bg-card">
          <table className="min-w-full text-sm">
            <thead className="border-b border-bg-modal bg-bg-page/40 text-left text-fg-muted">
              <tr>
                <th className="px-3 py-2">Title</th>
                <th className="px-3 py-2">Priority</th>
                <th className="px-3 py-2">Visible to</th>
                <th className="px-3 py-2">Pinned</th>
                <th className="px-3 py-2">Expires at</th>
                <th className="px-3 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((n) => (
                <tr key={n.id} className="border-b border-bg-modal/60">
                  <td className="px-3 py-2 text-fg-white">{n.title}</td>
                  <td className="px-3 py-2">
                    <span className={`rounded px-2 py-0.5 text-xs ${badgeCls(n.priority)}`}>{n.priority}</span>
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex flex-wrap gap-1">
                      {n.visible_to_roles.map((id) => (
                        <span key={id} className="rounded bg-bg-modal px-1.5 py-0.5 text-xs text-fg-muted">
                          {roleNameById.get(id) ?? `Role ${id}`}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td className="px-3 py-2">{n.is_pinned ? <Pin className="h-4 w-4 text-accent" /> : "—"}</td>
                  <td className="px-3 py-2 text-fg-muted">{n.expires_at ? n.expires_at : "Never"}</td>
                  <td className="px-3 py-2 text-right">
                    <div className="inline-flex gap-2">
                      <Button type="button" size="sm" variant="secondary" onClick={() => setEdit(n)}>
                        Edit
                      </Button>
                      <Button type="button" size="sm" variant="secondary" onClick={() => setDel(n)}>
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
        <NoticeEditor
          token={token}
          roles={roles}
          onClose={() => setOpenAdd(false)}
          onSaved={() => {
            setOpenAdd(false);
            void load();
            showSuccess("Notice posted. It is now visible on the Dashboard for the selected roles.");
          }}
          showError={showError}
        />
      ) : null}

      {edit ? (
        <NoticeEditor
          token={token}
          roles={roles}
          initial={edit}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null);
            void load();
            showSuccess("Notice updated.");
          }}
          showError={showError}
        />
      ) : null}

      <ConfirmationModal
        open={del != null}
        title="Delete Notice"
        description="This notice will be permanently deleted."
        destructive
        onCancel={() => setDel(null)}
        onConfirm={async () => {
          const row = del;
          setDel(null);
          if (!row || !token) {
            return;
          }
          try {
            await apiDelete(`/api/notices/${row.id}`, token);
            showSuccess("Notice deleted.");
            void load();
          } catch (e) {
            showError(getApiErrorMessage(e, "Could not delete notice."));
          }
        }}
      />
    </SettingsSectionShell>
  );
};

function NoticeEditor({
  token,
  roles,
  initial,
  onClose,
  onSaved,
  showError,
}: {
  token: string | null;
  roles: RoleRow[];
  initial?: NoticeRow;
  onClose: () => void;
  onSaved: () => void;
  showError: (m: string) => void;
}): JSX.Element {
  const [title, setTitle] = useState(initial?.title ?? "");
  const [body, setBody] = useState(initial?.body ?? "");
  const [priority, setPriority] = useState<NoticePriority>(initial?.priority ?? "NORMAL");
  const [visible, setVisible] = useState<number[]>(initial?.visible_to_roles ?? []);
  const [pinned, setPinned] = useState(initial?.is_pinned ?? false);
  const [expiresAt, setExpiresAt] = useState(initial?.expires_at ? initial.expires_at.slice(0, 16) : "");
  const [saving, setSaving] = useState(false);

  const toggleRole = (id: number): void =>
    setVisible((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const submit = async (): Promise<void> => {
    if (!token) {
      return;
    }
    if (!title.trim() || !body.trim() || visible.length === 0) {
      showError("Title, body and at least one role are required.");
      return;
    }
    setSaving(true);
    try {
      const payload = {
        title: title.trim(),
        body: body.trim(),
        priority,
        visible_to_roles: visible,
        is_pinned: pinned,
        expires_at: expiresAt ? new Date(expiresAt).toISOString() : null,
      };
      if (initial) {
        await apiPut(`/api/notices/${initial.id}`, payload, token);
      } else {
        await apiPost("/api/notices", payload, token);
      }
      onSaved();
    } catch (e) {
      if (e instanceof ApiError) {
        showError(e.message);
      } else {
        showError("Could not save notice.");
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] w-full max-w-2xl -translate-x-1/2 -translate-y-1/2 rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-xl">
          <Dialog.Title className="text-lg font-semibold text-fg-white">
            {initial ? "Edit Notice" : "Add Notice"}
          </Dialog.Title>
          <div className="mt-4 max-h-[70vh] space-y-4 overflow-y-auto pr-1">
            <div>
              <Label>Title</Label>
              <Input className="mt-1" value={title} onChange={(e) => setTitle(e.target.value)} />
            </div>
            <div>
              <Label>Body</Label>
              <textarea
                className="mt-1 min-h-[130px] w-full rounded-md border border-bg-modal bg-bg-card px-3 py-2 text-sm text-fg-white"
                placeholder="Write your announcement here..."
                value={body}
                onChange={(e) => setBody(e.target.value)}
              />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <Label>Priority</Label>
                <select
                  className="mt-1 w-full rounded-md border border-bg-modal bg-bg-card px-3 py-2 text-sm"
                  value={priority}
                  onChange={(e) => setPriority(e.target.value as NoticePriority)}
                >
                  <option value="LOW">LOW</option>
                  <option value="NORMAL">NORMAL</option>
                  <option value="HIGH">HIGH</option>
                  <option value="URGENT">URGENT</option>
                </select>
              </div>
              <div>
                <Label>Expires At</Label>
                <div className="mt-1">
                  <DateTimePicker
                    value={expiresAt}
                    onChange={setExpiresAt}
                    placeholder="No expiry"
                  />
                </div>
              </div>
              <label className="mt-6 inline-flex items-center gap-2 text-sm text-fg-muted">
                <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />
                Pin to top
              </label>
            </div>
            <div>
              <div className="mb-2 flex items-center justify-between">
                <Label>Visible To Roles</Label>
                <div className="space-x-2">
                  <Button type="button" size="sm" variant="secondary" onClick={() => setVisible(roles.map((r) => r.id))}>
                    Select All
                  </Button>
                  <Button type="button" size="sm" variant="secondary" onClick={() => setVisible([])}>
                    Deselect All
                  </Button>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {roles.map((r) => (
                  <label key={r.id} className="inline-flex items-center gap-2 rounded border border-bg-modal px-2 py-1 text-sm">
                    <input type="checkbox" checked={visible.includes(r.id)} onChange={() => toggleRole(r.id)} />
                    {r.name}
                  </label>
                ))}
              </div>
            </div>
          </div>
          <div className="mt-6 flex gap-2">
            <Button type="button" variant="secondary" className="flex-1" onClick={onClose}>
              Cancel
            </Button>
            <Button type="button" className="flex-1" disabled={saving} onClick={() => void submit()}>
              {saving ? "Saving..." : initial ? "Save" : "Create"}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
