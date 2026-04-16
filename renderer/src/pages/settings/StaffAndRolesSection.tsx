import { useCallback, useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Check, Eye, EyeOff, Loader2, Pencil, UserCheck, UserPlus, UserX, X } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Badge } from "@renderer/components/ui/badge";
import { Label } from "@renderer/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@renderer/components/ui/tabs";
import { ConfirmationModal } from "@renderer/components/modals/ConfirmationModal";
import { InfoModal } from "@renderer/components/modals/InfoModal";
import { TextInput } from "@renderer/components/forms/TextInput";
import { ToggleSwitch } from "@renderer/components/forms/ToggleSwitch";
import { SettingsSectionShell } from "@renderer/pages/settings/SettingsSectionShell";
import { ApiError, apiDelete, apiGet, apiPost, apiPut, getApiErrorMessage } from "@renderer/lib/api";
import { PERMISSION_GROUPS, ALL_PERMISSION_IDS } from "@renderer/lib/permission-matrix";
import { useToast } from "@renderer/hooks/useToast";
import { useAuthStore } from "@renderer/stores/auth-store";
import { Tooltip, TooltipContent, TooltipTrigger } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/utils";
import { Input } from "@renderer/components/ui/input";

interface StaffMember {
  id: number;
  name: string;
  username: string;
  roleId: number;
  roleName: string;
  isActive: number;
  pin: string | null;
  createdAt: string;
  updatedAt: string;
}

interface RoleRow {
  id: number;
  name: string;
  isDefault: number;
  createdAt: string;
  permissions: string[];
  activeStaffCount: number;
  assignedStaffCount: number;
}

function roleBadgeVariant(roleName: string): { className: string } {
  if (roleName === "Admin") {
    return { className: "border border-accent/50 bg-accent/15 text-accent" };
  }
  if (roleName === "Cashier") {
    return { className: "border border-fg-blue/40 bg-fg-blue/15 text-fg-blue" };
  }
  if (roleName === "Waiter") {
    return { className: "border border-fg-green/40 bg-fg-green/15 text-fg-green" };
  }
  if (roleName === "Kitchen Staff") {
    return { className: "border border-fg-yellow/40 bg-fg-yellow/15 text-fg-yellow" };
  }
  return { className: "border border-bg-modal bg-bg-modal/50 text-fg-muted" };
}

function passwordStrengthLabel(pw: string): "weak" | "fair" | "strong" {
  if (pw.length === 0) {
    return "weak";
  }
  const ok = pw.length >= 8 && /[a-z]/.test(pw) && /[A-Z]/.test(pw) && /\d/.test(pw);
  if (!ok) {
    return pw.length < 8 ? "weak" : "fair";
  }
  return "strong";
}

export const StaffAndRolesSection = (): JSX.Element => {
  const token = useAuthStore((s) => s.token);
  const currentUser = useAuthStore((s) => s.user);
  const { showSuccess, showError } = useToast();

  const [tab, setTab] = useState<"staff" | "roles">("staff");

  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [activeAdminCount, setActiveAdminCount] = useState(0);
  const [roles, setRoles] = useState<RoleRow[]>([]);
  const [loadingStaff, setLoadingStaff] = useState(true);
  const [loadingRoles, setLoadingRoles] = useState(true);

  const [addOpen, setAddOpen] = useState(false);
  const [editStaff, setEditStaff] = useState<StaffMember | null>(null);
  const [resetPwOpen, setResetPwOpen] = useState(false);
  const [deactivateTarget, setDeactivateTarget] = useState<StaffMember | null>(null);
  const [reactivateTarget, setReactivateTarget] = useState<StaffMember | null>(null);

  const [formName, setFormName] = useState("");
  const [formUser, setFormUser] = useState("");
  const [formPw, setFormPw] = useState("");
  const [formPw2, setFormPw2] = useState("");
  const [formRoleId, setFormRoleId] = useState<string>("");
  const [formPin, setFormPin] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [showPw2, setShowPw2] = useState(false);
  const [userCheck, setUserCheck] = useState<"idle" | "loading" | "ok" | "taken">("idle");
  const [savingStaff, setSavingStaff] = useState(false);

  const [newPw, setNewPw] = useState("");
  const [newPw2, setNewPw2] = useState("");
  const [showNp, setShowNp] = useState(false);
  const [showNp2, setShowNp2] = useState(false);
  const [savingPw, setSavingPw] = useState(false);

  const [roleModal, setRoleModal] = useState<{ mode: "add" } | { mode: "edit"; role: RoleRow } | null>(null);
  const [roleName, setRoleName] = useState("");
  const [rolePerms, setRolePerms] = useState<Set<string>>(() => new Set());
  const [rolePermConfirmOpen, setRolePermConfirmOpen] = useState(false);
  const [savingRole, setSavingRole] = useState(false);
  const [deleteRoleTarget, setDeleteRoleTarget] = useState<RoleRow | null>(null);
  const [roleBlockInfo, setRoleBlockInfo] = useState<RoleRow | null>(null);

  const loadStaff = useCallback(async (): Promise<void> => {
    if (!token) {
      return;
    }
    setLoadingStaff(true);
    try {
      const data = await apiGet<{ staff: StaffMember[]; activeAdminCount: number }>("/api/staff", token);
      setStaff(data.staff);
      setActiveAdminCount(data.activeAdminCount);
    } catch (e) {
      showError(getApiErrorMessage(e, "Failed to load staff."));
    } finally {
      setLoadingStaff(false);
    }
  }, [token, showError]);

  const loadRoles = useCallback(async (): Promise<void> => {
    if (!token) {
      return;
    }
    setLoadingRoles(true);
    try {
      const data = await apiGet<{ roles: RoleRow[] }>("/api/roles", token);
      setRoles(data.roles);
    } catch (e) {
      showError(getApiErrorMessage(e, "Failed to load roles."));
    } finally {
      setLoadingRoles(false);
    }
  }, [token, showError]);

  useEffect(() => {
    void loadStaff();
  }, [loadStaff]);

  useEffect(() => {
    void loadRoles();
  }, [loadRoles]);

  const excludeIdForUserCheck = editStaff?.id;

  useEffect(() => {
    if (!addOpen && !editStaff) {
      return;
    }
    const u = formUser.trim();
    if (u.length < 4 || !/^[a-zA-Z0-9_]+$/.test(u)) {
      setUserCheck("idle");
      return;
    }
    let cancelled = false;
    const t = window.setTimeout(() => {
      void (async () => {
        setUserCheck("loading");
        try {
          if (!token) {
            return;
          }
          const q = new URLSearchParams({ username: u });
          if (excludeIdForUserCheck) {
            q.set("exclude_id", String(excludeIdForUserCheck));
          }
          const res = await apiGet<{ available: boolean }>(`/api/staff/check-username?${q}`, token);
          if (!cancelled) {
            setUserCheck(res.available ? "ok" : "taken");
          }
        } catch {
          if (!cancelled) {
            setUserCheck("idle");
          }
        }
      })();
    }, 600);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [formUser, addOpen, editStaff, token, excludeIdForUserCheck]);

  const openAddStaff = (): void => {
    setFormName("");
    setFormUser("");
    setFormPw("");
    setFormPw2("");
    setFormRoleId("");
    setFormPin("");
    setUserCheck("idle");
    setAddOpen(true);
  };

  const openEditStaff = (s: StaffMember): void => {
    setFormName(s.name);
    setFormUser(s.username);
    setFormRoleId(String(s.roleId));
    setFormPin(s.pin ?? "");
    setUserCheck("idle");
    setEditStaff(s);
  };

  const pwOk =
    formPw.length >= 8 && /[a-z]/.test(formPw) && /[A-Z]/.test(formPw) && /\d/.test(formPw) && formPw === formPw2;
  const pinOk = formPin.trim() === "" || /^\d{4,6}$/.test(formPin.trim());
  const addValid =
    formName.trim() &&
    formUser.length >= 4 &&
    /^[a-zA-Z0-9_]+$/.test(formUser) &&
    userCheck === "ok" &&
    pwOk &&
    formRoleId !== "" &&
    pinOk;

  const submitAdd = async (): Promise<void> => {
    if (!addValid || !token) {
      return;
    }
    setSavingStaff(true);
    try {
      const created = await apiPost<StaffMember>(
        "/api/staff",
        {
          name: formName.trim(),
          username: formUser.trim(),
          password: formPw,
          role_id: Number(formRoleId),
          pin: formPin.trim() || undefined,
        },
        token
      );
      setStaff((prev) => [...prev, created].sort((a, b) => a.name.localeCompare(b.name)));
      showSuccess("Staff member created successfully.");
      setAddOpen(false);
      void loadStaff();
    } catch (e) {
      if (e instanceof ApiError && e.code === "USERNAME_TAKEN") {
        showError("Username already taken.");
      } else {
        showError("Could not create staff member.");
      }
    } finally {
      setSavingStaff(false);
    }
  };

  const editValid =
    formName.trim() &&
    formUser.length >= 4 &&
    /^[a-zA-Z0-9_]+$/.test(formUser) &&
    userCheck === "ok" &&
    formRoleId !== "" &&
    (formPin.trim() === "" || /^\d{4,6}$/.test(formPin.trim()));

  const submitEdit = async (): Promise<void> => {
    if (!editValid || !editStaff || !token) {
      return;
    }
    setSavingStaff(true);
    try {
      const updated = await apiPut<StaffMember>(
        `/api/staff/${editStaff.id}`,
        {
          name: formName.trim(),
          username: formUser.trim(),
          role_id: Number(formRoleId),
          pin: formPin.trim() === "" ? null : formPin.trim(),
        },
        token
      );
      setStaff((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      showSuccess("Staff member updated successfully.");
      setEditStaff(null);
      void loadStaff();
    } catch {
      showError("Could not update staff member.");
    } finally {
      setSavingStaff(false);
    }
  };

  const submitResetPw = async (): Promise<void> => {
    if (!editStaff || !token) {
      return;
    }
    if (
      newPw.length < 8 ||
      !/[a-z]/.test(newPw) ||
      !/[A-Z]/.test(newPw) ||
      !/\d/.test(newPw) ||
      newPw !== newPw2
    ) {
      showError("Password does not meet requirements or does not match.");
      return;
    }
    setSavingPw(true);
    try {
      await apiPut(
        `/api/staff/${editStaff.id}`,
        {
          new_password: newPw,
        },
        token
      );
      showSuccess("Password reset successfully. The staff member will need to log in again.");
      setResetPwOpen(false);
      setNewPw("");
      setNewPw2("");
    } catch {
      showError("Could not reset password.");
    } finally {
      setSavingPw(false);
    }
  };

  const tryDeactivate = (s: StaffMember): void => {
    if (currentUser?.id === s.id) {
      showError("You cannot deactivate your own account.");
      return;
    }
    if (s.roleName === "Admin" && s.isActive === 1 && activeAdminCount <= 1) {
      showError("Cannot deactivate the last active Admin account. The system requires at least one active Admin.");
      return;
    }
    setDeactivateTarget(s);
  };

  const confirmDeactivate = async (): Promise<void> => {
    if (!deactivateTarget || !token) {
      return;
    }
    try {
      const updated = await apiPut<StaffMember>(`/api/staff/${deactivateTarget.id}/deactivate`, {}, token);
      setStaff((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
      showSuccess("Staff member deactivated.");
      void loadStaff();
    } catch (e) {
      if (e instanceof ApiError && e.code === "LAST_ADMIN") {
        showError(e.message);
      } else {
        showError("Could not deactivate staff member.");
      }
    } finally {
      setDeactivateTarget(null);
    }
  };

  const confirmReactivate = async (): Promise<void> => {
    if (!reactivateTarget || !token) {
      return;
    }
    try {
      const updated = await apiPut<StaffMember>(
        `/api/staff/${reactivateTarget.id}`,
        { is_active: 1 },
        token
      );
      setStaff((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
      showSuccess("Staff member reactivated.");
      void loadStaff();
    } catch {
      showError("Could not reactivate staff member.");
    } finally {
      setReactivateTarget(null);
    }
  };

  const openRoleModal = (mode: "add" | "edit", role?: RoleRow): void => {
    if (mode === "add") {
      setRoleName("");
      setRolePerms(new Set());
      setRoleModal({ mode: "add" });
    } else if (role) {
      setRoleName(role.name);
      setRolePerms(new Set(role.permissions));
      setRoleModal({ mode: "edit", role });
    }
  };

  const runSaveRole = async (): Promise<void> => {
    if (!roleModal || !token) {
      return;
    }
    const name = roleName.trim();
    if (!name) {
      return;
    }
    const perms = ALL_PERMISSION_IDS.filter((p) => rolePerms.has(p));
    setSavingRole(true);
    try {
      if (roleModal.mode === "add") {
        const created = await apiPost<RoleRow>("/api/roles", { name, permissions: perms }, token);
        setRoles((prev) => [...prev, created].sort((a, b) => a.name.localeCompare(b.name)));
        showSuccess("Role created.");
      } else {
        const updated = await apiPut<RoleRow>(
          `/api/roles/${roleModal.role.id}`,
          { name, permissions: perms },
          token
        );
        setRoles((prev) => prev.map((r) => (r.id === updated.id ? updated : r)).sort((a, b) => a.name.localeCompare(b.name)));
        showSuccess("Role updated.");
      }
      setRoleModal(null);
      setRolePermConfirmOpen(false);
      void loadStaff();
    } catch (e) {
      if (e instanceof ApiError && e.code === "DUPLICATE_NAME") {
        showError("A role with this name already exists.");
      } else {
        showError("Could not save role.");
      }
    } finally {
      setSavingRole(false);
    }
  };

  const confirmDeleteRole = async (): Promise<void> => {
    if (!deleteRoleTarget || !token) {
      return;
    }
    try {
      await apiDelete(`/api/roles/${deleteRoleTarget.id}`, token);
      setRoles((prev) => prev.filter((r) => r.id !== deleteRoleTarget.id));
      showSuccess("Role deleted.");
    } catch {
      showError("Could not delete role.");
    } finally {
      setDeleteRoleTarget(null);
    }
  };

  const staffPanel = (
    <div>
      <div className="mb-4 flex justify-end">
        <Button type="button" className="bg-accent hover:brightness-110" onClick={openAddStaff}>
          <UserPlus className="mr-2 h-4 w-4" />
          Add Staff
        </Button>
      </div>
      {loadingStaff ? (
        <div className="h-32 animate-pulse rounded-lg bg-bg-modal" />
      ) : (
        <ul className="space-y-2">
          {staff.map((s) => {
            const inactive = s.isActive !== 1;
            const rb = roleBadgeVariant(s.roleName);
            return (
              <li
                key={s.id}
                className={cn(
                  "flex flex-wrap items-center gap-3 rounded-lg border border-bg-modal bg-bg-card px-4 py-3",
                  inactive && "opacity-60"
                )}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-fg-white">
                      {s.name}
                      {inactive ? <span className="ml-2 text-sm font-normal text-fg-muted">(Deactivated)</span> : null}
                    </span>
                    {inactive ? (
                      <Badge className="border-fg-red/40 bg-fg-red/15 text-fg-red">Deactivated</Badge>
                    ) : (
                      <Badge className="border-fg-green/40 bg-fg-green/15 text-fg-green">Active</Badge>
                    )}
                  </div>
                  <p className="text-sm text-fg-muted">@{s.username}</p>
                  <Badge className={cn("mt-2", rb.className)}>{s.roleName}</Badge>
                </div>
                <Button type="button" variant="secondary" size="sm" onClick={() => openEditStaff(s)}>
                  <Pencil className="h-4 w-4" />
                </Button>
                {s.isActive === 1 ? (
                  <Button type="button" variant="secondary" size="sm" onClick={() => tryDeactivate(s)}>
                    <UserX className="h-4 w-4 text-fg-red" />
                  </Button>
                ) : (
                  <Button type="button" variant="secondary" size="sm" onClick={() => setReactivateTarget(s)}>
                    <UserCheck className="h-4 w-4 text-fg-green" />
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );

  const rolesPanel = (
    <div>
      <div className="mb-4 flex justify-end">
        <Button type="button" onClick={() => openRoleModal("add")}>
          Add Role
        </Button>
      </div>
      {loadingRoles ? (
        <div className="h-32 animate-pulse rounded-lg bg-bg-modal" />
      ) : (
        <ul className="space-y-2">
          {roles.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-bg-modal bg-bg-card px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-fg-white">{r.name}</span>
                  {r.isDefault === 1 ? (
                    <Badge className="border-fg-blue/40 bg-fg-blue/15 text-fg-blue">Default</Badge>
                  ) : null}
                </div>
                <p className="text-sm text-fg-muted">{r.permissions.length} permissions granted</p>
                <p className="text-sm text-fg-muted">{r.activeStaffCount} staff members</p>
              </div>
              <Button type="button" variant="secondary" size="sm" onClick={() => openRoleModal("edit", r)}>
                <Pencil className="h-4 w-4" />
              </Button>
              {r.isDefault === 1 ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="inline-flex">
                      <Button type="button" variant="secondary" size="sm" disabled className="opacity-50">
                        Delete
                      </Button>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent>Default roles cannot be deleted</TooltipContent>
                </Tooltip>
              ) : (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    if (r.assignedStaffCount > 0) {
                      setRoleBlockInfo(r);
                    } else {
                      setDeleteRoleTarget(r);
                    }
                  }}
                >
                  Delete
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );

  return (
    <SettingsSectionShell
      title="Staff and Role Management"
      description="Manage staff accounts, roles, and permissions."
    >
      <Tabs value={tab} onValueChange={(v) => setTab(v as "staff" | "roles")}>
        <TabsList className="mb-4">
          <TabsTrigger value="staff">Staff</TabsTrigger>
          <TabsTrigger value="roles">Roles</TabsTrigger>
        </TabsList>
        <TabsContent value="staff">{staffPanel}</TabsContent>
        <TabsContent value="roles">{rolesPanel}</TabsContent>
      </Tabs>

      <Dialog.Root
        open={addOpen}
        onOpenChange={(o) => {
          if (!o) {
            setAddOpen(false);
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] max-h-[90vh] w-full max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-xl">
            <div className="flex items-start justify-between gap-2">
              <Dialog.Title className="text-lg font-semibold text-fg-white">Add Staff Member</Dialog.Title>
              <button type="button" className="text-fg-muted hover:text-fg-white" onClick={() => setAddOpen(false)}>
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="mt-4 space-y-4">
              <TextInput id="as-name" label="Full Name" value={formName} onChange={(e) => setFormName(e.target.value)} />
              <div>
                <TextInput id="as-user" label="Username" value={formUser} onChange={(e) => setFormUser(e.target.value)} />
                <div className="mt-1 flex items-center gap-2 text-sm">
                  {userCheck === "loading" ? <Loader2 className="h-4 w-4 animate-spin text-fg-muted" /> : null}
                  {userCheck === "ok" ? (
                    <span className="text-fg-green">
                      <Check className="mr-1 inline h-4 w-4" />
                      Username available
                    </span>
                  ) : null}
                  {userCheck === "taken" ? <span className="text-fg-red">Username already taken.</span> : null}
                </div>
              </div>
              <div>
                <Label className="text-fg-white">Password</Label>
                <div className="relative mt-1">
                  <Input
                    type={showPw ? "text" : "password"}
                    className="border-bg-modal bg-bg-card pr-10 text-fg-white"
                    value={formPw}
                    onChange={(e) => setFormPw(e.target.value)}
                  />
                  <button
                    type="button"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-fg-muted"
                    onClick={() => setShowPw(!showPw)}
                  >
                    {showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                <p className="mt-1 text-xs text-fg-muted">
                  Strength:{" "}
                  <span
                    className={cn(
                      passwordStrengthLabel(formPw) === "strong" && "text-fg-green",
                      passwordStrengthLabel(formPw) === "fair" && "text-fg-yellow",
                      passwordStrengthLabel(formPw) === "weak" && "text-fg-red"
                    )}
                  >
                    {passwordStrengthLabel(formPw)}
                  </span>
                </p>
              </div>
              <div>
                <Label className="text-fg-white">Confirm Password</Label>
                <div className="relative mt-1">
                  <Input
                    type={showPw2 ? "text" : "password"}
                    className="border-bg-modal bg-bg-card pr-10 text-fg-white"
                    value={formPw2}
                    onChange={(e) => setFormPw2(e.target.value)}
                  />
                  <button
                    type="button"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-fg-muted"
                    onClick={() => setShowPw2(!showPw2)}
                  >
                    {showPw2 ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
              <div className="space-y-1.5">
                <Label className="text-fg-white">Assigned Role</Label>
                <select
                  className="w-full rounded-md border border-bg-modal bg-bg-card px-3 py-2 text-fg-white"
                  value={formRoleId}
                  onChange={(e) => setFormRoleId(e.target.value)}
                >
                  <option value="" disabled>
                    Select role…
                  </option>
                  {roles.map((r) => (
                    <option key={r.id} value={String(r.id)}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </div>
              <TextInput
                id="as-pin"
                label="PIN"
                inputMode="numeric"
                autoComplete="off"
                value={formPin}
                onChange={(e) => setFormPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
                helperText="Optional. Staff can use this PIN for quick login during service."
              />
            </div>
            <div className="mt-6 flex gap-2">
              <Button type="button" variant="secondary" className="flex-1" onClick={() => setAddOpen(false)}>
                Cancel
              </Button>
              <Button
                type="button"
                className="flex-1 bg-accent hover:brightness-110"
                disabled={!addValid || savingStaff}
                onClick={() => void submitAdd()}
              >
                Create Staff
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root
        open={editStaff !== null}
        onOpenChange={(o) => {
          if (!o) {
            setEditStaff(null);
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] max-h-[90vh] w-full max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-xl">
            <div className="flex items-start justify-between gap-2">
              <Dialog.Title className="text-lg font-semibold text-fg-white">Edit Staff Member</Dialog.Title>
              <button type="button" className="text-fg-muted hover:text-fg-white" onClick={() => setEditStaff(null)}>
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="mt-4 space-y-4">
              <TextInput id="es-name" label="Full Name" value={formName} onChange={(e) => setFormName(e.target.value)} />
              <div>
                <TextInput id="es-user" label="Username" value={formUser} onChange={(e) => setFormUser(e.target.value)} />
                <div className="mt-1 flex items-center gap-2 text-sm">
                  {userCheck === "loading" ? <Loader2 className="h-4 w-4 animate-spin text-fg-muted" /> : null}
                  {userCheck === "ok" ? (
                    <span className="text-fg-green">
                      <Check className="mr-1 inline h-4 w-4" />
                      Username available
                    </span>
                  ) : null}
                  {userCheck === "taken" ? <span className="text-fg-red">Username already taken.</span> : null}
                </div>
              </div>
              <div className="space-y-1.5">
                <Label className="text-fg-white">Assigned Role</Label>
                <select
                  className="w-full rounded-md border border-bg-modal bg-bg-card px-3 py-2 text-fg-white"
                  value={formRoleId}
                  onChange={(e) => setFormRoleId(e.target.value)}
                >
                  {roles.map((r) => (
                    <option key={r.id} value={String(r.id)}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </div>
              <TextInput
                id="es-pin"
                label="PIN"
                inputMode="numeric"
                autoComplete="off"
                value={formPin}
                onChange={(e) => setFormPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
                helperText="Optional. Staff can use this PIN for quick login during service."
              />
              <div className="rounded-lg border border-bg-modal p-4">
                <p className="text-sm text-fg-muted">Password changes use a separate reset flow.</p>
                <Button type="button" className="mt-2" variant="secondary" onClick={() => setResetPwOpen(true)}>
                  Reset Password
                </Button>
              </div>
            </div>
            <div className="mt-6 flex gap-2">
              <Button type="button" variant="secondary" className="flex-1" onClick={() => setEditStaff(null)}>
                Cancel
              </Button>
              <Button type="button" className="flex-1" disabled={!editValid || savingStaff} onClick={() => void submitEdit()}>
                Save Changes
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root
        open={resetPwOpen}
        onOpenChange={(o) => {
          if (!o) {
            setResetPwOpen(false);
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[85] bg-bg-modal/70" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[90] w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-xl">
            <Dialog.Title className="text-lg font-semibold text-fg-white">Reset Password</Dialog.Title>
            <div className="mt-4 space-y-3">
              <div>
                <Label className="text-fg-white">New Password</Label>
                <div className="relative mt-1">
                  <Input
                    type={showNp ? "text" : "password"}
                    className="border-bg-modal bg-bg-card pr-10 text-fg-white"
                    value={newPw}
                    onChange={(e) => setNewPw(e.target.value)}
                  />
                  <button
                    type="button"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-fg-muted"
                    onClick={() => setShowNp(!showNp)}
                  >
                    {showNp ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
              <div>
                <Label className="text-fg-white">Confirm New Password</Label>
                <div className="relative mt-1">
                  <Input
                    type={showNp2 ? "text" : "password"}
                    className="border-bg-modal bg-bg-card pr-10 text-fg-white"
                    value={newPw2}
                    onChange={(e) => setNewPw2(e.target.value)}
                  />
                  <button
                    type="button"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-fg-muted"
                    onClick={() => setShowNp2(!showNp2)}
                  >
                    {showNp2 ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
            </div>
            <div className="mt-6 flex gap-2">
              <Button type="button" variant="secondary" className="flex-1" onClick={() => setResetPwOpen(false)}>
                Cancel
              </Button>
              <Button type="button" className="flex-1" disabled={savingPw} onClick={() => void submitResetPw()}>
                Save
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root
        open={roleModal !== null}
        onOpenChange={(o) => {
          if (!o) {
            setRoleModal(null);
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] max-h-[90vh] w-full max-w-xl -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-xl">
            <div className="flex items-start justify-between gap-2">
              <Dialog.Title className="text-lg font-semibold text-fg-white">
                {roleModal?.mode === "edit" ? `Edit Role: ${roleModal.role.name}` : "Create New Role"}
              </Dialog.Title>
              <button type="button" className="text-fg-muted hover:text-fg-white" onClick={() => setRoleModal(null)}>
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="mt-4 space-y-4">
              <TextInput id="rn" label="Role Name" value={roleName} onChange={(e) => setRoleName(e.target.value)} />
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setRolePerms(new Set(ALL_PERMISSION_IDS))}
                >
                  Select All
                </Button>
                <Button type="button" variant="secondary" size="sm" onClick={() => setRolePerms(new Set())}>
                  Deselect All
                </Button>
              </div>
              <div className="max-h-[50vh] space-y-6 overflow-y-auto pr-1">
                {PERMISSION_GROUPS.map((g) => (
                  <div key={g.heading}>
                    <h3 className="mb-2 text-sm font-semibold text-fg-yellow">{g.heading}</h3>
                    <ul className="space-y-3">
                      {g.permissions.map((p) => (
                        <li
                          key={p.id}
                          className="flex items-start justify-between gap-3 rounded-md border border-bg-modal/60 bg-bg-card/40 px-3 py-2"
                        >
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-fg-white">{p.label}</p>
                            <p className="text-xs text-fg-muted">{p.description}</p>
                          </div>
                          <ToggleSwitch
                            id={`perm-${p.id}`}
                            label="Granted"
                            checked={rolePerms.has(p.id)}
                            onCheckedChange={(c) => {
                              setRolePerms((prev) => {
                                const next = new Set(prev);
                                if (c) {
                                  next.add(p.id);
                                } else {
                                  next.delete(p.id);
                                }
                                return next;
                              });
                            }}
                          />
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            </div>
            <div className="mt-6 flex gap-2">
              <Button type="button" variant="secondary" className="flex-1" onClick={() => setRoleModal(null)}>
                Cancel
              </Button>
              <Button
                type="button"
                className="flex-1"
                disabled={!roleName.trim() || savingRole}
                onClick={() => setRolePermConfirmOpen(true)}
              >
                Save
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <ConfirmationModal
        open={rolePermConfirmOpen}
        title="Update Role Permissions"
        description="Permission changes will take effect immediately for all staff members currently assigned to this role. No re-login is required."
        onCancel={() => setRolePermConfirmOpen(false)}
        onConfirm={() => void runSaveRole()}
        confirmDisabled={savingRole}
      />

      <ConfirmationModal
        open={deactivateTarget !== null}
        title="Deactivate Staff Member"
        description="This staff member will no longer be able to log in. All their historical orders, receipts, and activity will be preserved. You can reactivate this account at any time."
        destructive
        onCancel={() => setDeactivateTarget(null)}
        onConfirm={() => void confirmDeactivate()}
      />

      <ConfirmationModal
        open={reactivateTarget !== null}
        title="Reactivate Staff Member"
        description="This staff member will be able to log in again with their existing credentials."
        onCancel={() => setReactivateTarget(null)}
        onConfirm={() => void confirmReactivate()}
      />

      <ConfirmationModal
        open={deleteRoleTarget !== null}
        title="Delete Role"
        description="This role has no staff members assigned to it and will be permanently deleted."
        destructive
        onCancel={() => setDeleteRoleTarget(null)}
        onConfirm={() => void confirmDeleteRole()}
      />

      <InfoModal
        open={roleBlockInfo !== null}
        title="Cannot delete role"
        message={
          roleBlockInfo
            ? `This role cannot be deleted because ${roleBlockInfo.assignedStaffCount} staff member(s) are assigned to it (including deactivated accounts). Please reassign all staff members to a different role before deleting.`
            : ""
        }
        closeLabel="Close"
        onClose={() => setRoleBlockInfo(null)}
      />
    </SettingsSectionShell>
  );
};
