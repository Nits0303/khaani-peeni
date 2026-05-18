import { useCallback, useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Loader2,
  Pencil,
  Trash2,
  UserCheck,
  UserPlus,
  UserX,
  X,
} from "lucide-react";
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
import { subscribeRealtimeEvent } from "@renderer/lib/realtime";

type AttendanceStatus = "PRESENT" | "ABSENT" | "HALF_DAY" | "LEAVE";

interface TodayAttendance {
  status: AttendanceStatus;
  marked_by: number | null;
  marked_by_name?: string | null;
}

interface StaffMember {
  id: number;
  name: string;
  username: string;
  roleId: number;
  roleName: string;
  roleKey?: string | null;
  isActive: number;
  pin: string | null;
  shift?: string | null;
  /** Sprint 28 — for Kitchen Staff, the kitchen they are assigned to. */
  kitchenId?: number | null;
  kitchenName?: string | null;
  createdAt: string;
  updatedAt: string;
  today_attendance?: TodayAttendance | null;
}

interface KitchenLite {
  id: number;
  name: string;
  is_active: boolean;
}

interface RoleRow {
  id: number;
  name: string;
  roleKey?: string | null;
  isDefault: number;
  createdAt: string;
  permissions: string[];
  activeStaffCount: number;
  assignedStaffCount: number;
}

interface AttendanceRow {
  date: string;
  status: AttendanceStatus;
  notes?: string | null;
  marked_by_name?: string | null;
}

interface MonthLeaveItem {
  id: number;
  date: string;
  leave_type: "FULL_DAY" | "HALF_DAY";
  status: "PENDING" | "APPROVED" | "REJECTED";
}

interface LeaveRowDetail {
  id: number;
  date: string;
  leaveType: "FULL_DAY" | "HALF_DAY";
  status: "PENDING" | "APPROVED" | "REJECTED";
  reason?: string | null;
  reviewedAt?: string | null;
  reviewedByName?: string | null;
}

const SHIFT_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "MORNING", label: "Morning" },
  { value: "AFTERNOON", label: "Afternoon" },
  { value: "EVENING", label: "Evening" },
  { value: "NIGHT", label: "Night" },
  { value: "FULL_DAY", label: "Full Day" },
  { value: "SPLIT_SHIFT", label: "Split Shift" },
];

interface WarningRowDetail {
  id: number;
  severity: "LOW" | "MEDIUM" | "HIGH";
  message: string;
  issuerName?: string;
  createdAt?: string;
}

function roleBadgeVariant(roleName: string): { className: string } {
  if (roleName === "Admin") {
    return { className: "border border-accent/50 bg-accent/15 text-accent" };
  }
  if (roleName === "Manager") {
    return { className: "border border-fg-yellow/40 bg-fg-yellow/15 text-fg-yellow" };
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

const isAdminStaff = (s: { roleKey?: string | null; roleName: string }): boolean =>
  s.roleKey === "ADMIN" || s.roleName === "Admin";

const STATUS_PILL: Record<AttendanceStatus | "NONE", { cls: string; letter: string; title: string }> = {
  PRESENT: { cls: "bg-[#7ED99F] text-black", letter: "P", title: "Present" },
  ABSENT: { cls: "bg-[#F07070] text-black", letter: "A", title: "Absent" },
  HALF_DAY: { cls: "bg-[#F0D080] text-black", letter: "H", title: "Half Day" },
  LEAVE: { cls: "bg-[#7EC8E3] text-black", letter: "L", title: "Leave" },
  NONE: { cls: "bg-bg-modal text-fg-muted", letter: "—", title: "Not marked" },
};

const SHIFT_LABEL: Record<string, string> = {
  MORNING: "Morning",
  AFTERNOON: "Afternoon",
  EVENING: "Evening",
  NIGHT: "Night",
  FULL_DAY: "Full Day",
  SPLIT_SHIFT: "Split Shift",
};

const todayKey = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const monthKey = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
const dayKey = (d: Date): string => `${monthKey(d)}-${String(d.getDate()).padStart(2, "0")}`;
const fmtDateShort = (iso: string): string => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${String(d.getDate()).padStart(2, "0")} ${d.toLocaleString("default", { month: "short" })} ${d.getFullYear()}`;
};
const fmtDateTime = (iso: string): string => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${fmtDateShort(iso)} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

export const StaffAndRolesSection = (): JSX.Element => {
  const token = useAuthStore((s) => s.token);
  const currentUser = useAuthStore((s) => s.user);
  const branchName = useAuthStore((s) => s.branchName);
  const canManageStaff = useAuthStore((s) => s.hasPermission("CAN_MANAGE_STAFF"));
  const canManageRoles = useAuthStore((s) => s.hasPermission("CAN_MANAGE_ROLES"));
  const canManageAttendance = useAuthStore((s) => s.hasPermission("CAN_MANAGE_STAFF_ATTENDANCE"));
  const canManageLeave = useAuthStore((s) => s.hasPermission("CAN_MANAGE_LEAVE_REQUESTS"));
  const canCreateWarning = useAuthStore((s) => s.hasPermission("CAN_CREATE_WARNING"));
  const isAdmin = currentUser?.roleName === "Admin";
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
  // Sprint 28 — kitchen assignment for Kitchen Staff role only.
  const [formKitchenId, setFormKitchenId] = useState<string>("");
  const [kitchens, setKitchens] = useState<KitchenLite[]>([]);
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

  // Staff detail modal
  const [staffDetail, setStaffDetail] = useState<StaffMember | null>(null);
  const [detailMonth, setDetailMonth] = useState<Date>(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const [detailAttendance, setDetailAttendance] = useState<AttendanceRow[]>([]);
  const [detailMonthLeaves, setDetailMonthLeaves] = useState<MonthLeaveItem[]>([]);
  const [detailLeave, setDetailLeave] = useState<LeaveRowDetail[]>([]);
  const [detailLeaveExpanded, setDetailLeaveExpanded] = useState(false);
  const [detailWarnings, setDetailWarnings] = useState<WarningRowDetail[]>([]);

  // Header-driven edit mode for the left column (Shift dropdown + Salary pencil).
  const [detailEditMode, setDetailEditMode] = useState(false);
  const [editShift, setEditShift] = useState<string>(""); // "" === Not assigned

  // Salary unlock + inline edit
  const [salaryOpen, setSalaryOpen] = useState(false);
  const [salaryMasked, setSalaryMasked] = useState(true);
  const [salaryValue, setSalaryValue] = useState<number | null>(null);
  const [salaryCountdown, setSalaryCountdown] = useState(30);
  const [salaryEditing, setSalaryEditing] = useState(false);
  const [salaryEditValue, setSalaryEditValue] = useState("");
  const [verifyMode, setVerifyMode] = useState<"password" | "pin">("password");
  const [verifyPassword, setVerifyPassword] = useState("");
  const [verifyPin, setVerifyPin] = useState("");
  const [verifyError, setVerifyError] = useState<string | null>(null);

  // In-modal warning form
  const [warnSeverity, setWarnSeverity] = useState<"LOW" | "MEDIUM" | "HIGH">("LOW");
  const [warnMessage, setWarnMessage] = useState("");

  // Bottom-of-tab warning form
  const [bottomWarnUserId, setBottomWarnUserId] = useState<string>("");
  const [bottomWarnSeverity, setBottomWarnSeverity] = useState<"LOW" | "MEDIUM" | "HIGH">("LOW");
  const [bottomWarnMessage, setBottomWarnMessage] = useState("");

  // Confirm-delete-warning state
  const [warningToDelete, setWarningToDelete] = useState<WarningRowDetail | null>(null);

  // Calendar / row popovers
  const [rowPillPopover, setRowPillPopover] = useState<{ staffId: number } | null>(null);
  // For the calendar popover: mode=attendance shows P/H/A; mode=leave shows Approve/Reject for the given pending leave id.
  const [calPopover, setCalPopover] = useState<
    | { date: string; mode: "attendance" }
    | { date: string; mode: "leave"; leaveRequestId: number }
    | null
  >(null);

  useEffect(() => {
    const handler = (e: MouseEvent): void => {
      if (!rowPillPopover && !calPopover) return;
      const t = e.target as HTMLElement;
      if (t.closest("[data-pill-popover]") || t.closest("[data-cal-popover]") || t.closest("[data-pill-trigger]") || t.closest("[data-cal-trigger]")) return;
      setRowPillPopover(null);
      setCalPopover(null);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [rowPillPopover, calPopover]);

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

  const loadKitchens = useCallback(async (): Promise<void> => {
    if (!token) {
      return;
    }
    try {
      const data = await apiGet<{ kitchens: KitchenLite[] }>("/api/kitchens?active_only=1", token);
      setKitchens(data.kitchens);
    } catch {
      // Best-effort — staff editor still works without the kitchen list; we just
      // hide the kitchen selector.
    }
  }, [token]);

  useEffect(() => {
    void loadKitchens();
  }, [loadKitchens]);

  useEffect(() => {
    return subscribeRealtimeEvent("KITCHEN_UPDATED", () => {
      void loadKitchens();
    });
  }, [loadKitchens]);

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

  useEffect(() => {
    if (salaryMasked) {
      return;
    }
    if (salaryCountdown <= 0) {
      setSalaryMasked(true);
      setSalaryValue(null);
      setSalaryEditing(false);
      return;
    }
    const t = window.setTimeout(() => setSalaryCountdown((s) => s - 1), 1000);
    return () => window.clearTimeout(t);
  }, [salaryMasked, salaryCountdown]);

  // Detail data: load attendance/leave/warnings whenever the staff detail / month changes.
  const refreshMonth = useCallback(async (): Promise<void> => {
    if (!staffDetail || !token) return;
    if (!canManageAttendance) {
      setDetailAttendance([]);
      setDetailMonthLeaves([]);
      return;
    }
    try {
      const data = await apiGet<{ attendance: AttendanceRow[]; leave_requests: MonthLeaveItem[] }>(
        `/api/attendance?user_id=${staffDetail.id}&month=${monthKey(detailMonth)}`,
        token
      );
      setDetailAttendance(Array.isArray(data?.attendance) ? data.attendance : []);
      setDetailMonthLeaves(Array.isArray(data?.leave_requests) ? data.leave_requests : []);
    } catch {
      setDetailAttendance([]);
      setDetailMonthLeaves([]);
    }
  }, [staffDetail?.id, detailMonth, token, canManageAttendance]);

  useEffect(() => {
    void refreshMonth();
  }, [refreshMonth]);

  useEffect(() => {
    if (!staffDetail || !token) return;
    if (canManageLeave) {
      void apiGet<LeaveRowDetail[]>(`/api/leave-requests?user_id=${staffDetail.id}&page=1&limit=50`, token)
        .then((rows) => setDetailLeave(Array.isArray(rows) ? rows : []))
        .catch(() => setDetailLeave([]));
    } else {
      setDetailLeave([]);
    }
  }, [staffDetail?.id, token, canManageLeave]);

  useEffect(() => {
    if (!staffDetail || !token) return;
    void apiGet<WarningRowDetail[]>(`/api/warnings?user_id=${staffDetail.id}`, token)
      .then((rows) => setDetailWarnings(Array.isArray(rows) ? rows : []))
      .catch(() => setDetailWarnings([]));
  }, [staffDetail?.id, token]);

  // Real-time: refresh the open staff detail month when ATTENDANCE_MARKED arrives for that user.
  useEffect(() => {
    if (!staffDetail) return undefined;
    const off = subscribeRealtimeEvent("ATTENDANCE_MARKED", (raw) => {
      const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
      const userIdRaw = o.user_id ?? o.userId;
      const userId = typeof userIdRaw === "number" ? userIdRaw : Number.parseInt(String(userIdRaw ?? ""), 10);
      if (userId !== staffDetail.id) return;
      void refreshMonth();
      void loadStaff();
    });
    return off;
  }, [staffDetail?.id, refreshMonth, loadStaff]);

  // Real-time: leave decisions and new leave requests affect the calendar; refresh on event.
  useEffect(() => {
    if (!staffDetail) return undefined;
    const reloadLeave = (): void => {
      void refreshMonth();
      if (!token) return;
      void apiGet<LeaveRowDetail[]>(`/api/leave-requests?user_id=${staffDetail.id}&page=1&limit=50`, token)
        .then((rows) => setDetailLeave(Array.isArray(rows) ? rows : []))
        .catch(() => undefined);
    };
    const offDecided = subscribeRealtimeEvent("LEAVE_REQUEST_DECIDED", (raw) => {
      const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
      const userIdRaw = o.user_id ?? o.userId;
      const userId = typeof userIdRaw === "number" ? userIdRaw : Number.parseInt(String(userIdRaw ?? ""), 10);
      if (userId !== staffDetail.id) return;
      reloadLeave();
    });
    const offRequested = subscribeRealtimeEvent("LEAVE_REQUESTED", (raw) => {
      const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
      const userIdRaw = o.user_id ?? o.userId;
      const userId = typeof userIdRaw === "number" ? userIdRaw : Number.parseInt(String(userIdRaw ?? ""), 10);
      if (userId !== staffDetail.id) return;
      reloadLeave();
    });
    return () => {
      offDecided();
      offRequested();
    };
  }, [staffDetail?.id, refreshMonth, token]);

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
    setFormKitchenId("");
    setUserCheck("idle");
    setAddOpen(true);
  };

  const openEditStaff = (s: StaffMember): void => {
    setStaffDetail(null);
    setFormName(s.name);
    setFormUser(s.username);
    setFormRoleId(String(s.roleId));
    setFormPin(s.pin ?? "");
    setFormKitchenId(s.kitchenId != null ? String(s.kitchenId) : "");
    setUserCheck("idle");
    setEditStaff(s);
  };

  // Resolve the currently-selected role's roleKey so the form knows whether to
  // show the kitchen picker.
  const selectedRoleKey = useMemo(() => {
    const id = Number.parseInt(formRoleId, 10);
    if (!Number.isInteger(id)) {
      return null;
    }
    return roles.find((r) => r.id === id)?.roleKey ?? null;
  }, [formRoleId, roles]);

  const showKitchenPicker = selectedRoleKey === "KITCHEN_STAFF";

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
      const payload: Record<string, unknown> = {
        name: formName.trim(),
        username: formUser.trim(),
        password: formPw,
        role_id: Number(formRoleId),
        pin: formPin.trim() || undefined,
      };
      if (showKitchenPicker && formKitchenId) {
        payload.kitchen_id = Number.parseInt(formKitchenId, 10);
      }
      const created = await apiPost<StaffMember>("/api/staff", payload, token);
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
      const payload: Record<string, unknown> = {
        name: formName.trim(),
        username: formUser.trim(),
        role_id: Number(formRoleId),
        pin: formPin.trim() === "" ? null : formPin.trim(),
      };
      if (showKitchenPicker) {
        payload.kitchen_id = formKitchenId ? Number.parseInt(formKitchenId, 10) : null;
      }
      const updated = await apiPut<StaffMember>(
        `/api/staff/${editStaff.id}`,
        payload,
        token
      );
      setStaff((prev) => prev.map((s) => (s.id === updated.id ? { ...s, ...updated } : s)));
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
      setStaff((prev) => prev.map((x) => (x.id === updated.id ? { ...x, ...updated } : x)));
      if (staffDetail?.id === updated.id) setStaffDetail({ ...staffDetail, ...updated });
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
      setStaff((prev) => prev.map((x) => (x.id === updated.id ? { ...x, ...updated } : x)));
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

  const openStaffDetail = (s: StaffMember): void => {
    if (currentUser?.roleName === "Manager" && currentUser.id === s.id) {
      showError("Use your own Profile page for self-service attendance and leave.");
      return;
    }
    setStaffDetail(s);
    setDetailMonth(new Date(new Date().getFullYear(), new Date().getMonth(), 1));
    setDetailLeaveExpanded(false);
    setSalaryMasked(true);
    setSalaryValue(null);
    setSalaryEditing(false);
    setDetailEditMode(false);
    setEditShift(s.shift ?? "");
    setWarnSeverity("LOW");
    setWarnMessage("");
    setCalPopover(null);
  };

  const issueWarningInModal = async (): Promise<void> => {
    if (!token || !staffDetail || !warnMessage.trim()) {
      showError("Please enter a warning message.");
      return;
    }
    try {
      await apiPost(
        "/api/warnings",
        { user_id: staffDetail.id, severity: warnSeverity, message: warnMessage.trim() },
        token
      );
      showSuccess(`Warning issued to ${staffDetail.name}.`);
      setWarnMessage("");
      setWarnSeverity("LOW");
      const rows = await apiGet<WarningRowDetail[]>(`/api/warnings?user_id=${staffDetail.id}`, token);
      setDetailWarnings(Array.isArray(rows) ? rows : []);
    } catch (e) {
      showError(getApiErrorMessage(e, "Could not issue warning."));
    }
  };

  const issueWarningFromBottom = async (): Promise<void> => {
    if (!token || !bottomWarnUserId.trim() || !bottomWarnMessage.trim()) {
      showError("Please fill all warning fields.");
      return;
    }
    try {
      const target = staff.find((s) => s.id === Number(bottomWarnUserId));
      await apiPost(
        "/api/warnings",
        {
          user_id: Number(bottomWarnUserId),
          severity: bottomWarnSeverity,
          message: bottomWarnMessage.trim(),
        },
        token
      );
      showSuccess(`Warning issued to ${target?.name ?? "staff member"}.`);
      setBottomWarnUserId("");
      setBottomWarnMessage("");
      setBottomWarnSeverity("LOW");
    } catch (e) {
      showError(getApiErrorMessage(e, "Could not issue warning."));
    }
  };

  const verifyAndRevealSalary = async (): Promise<void> => {
    if (!token || !staffDetail) return;
    try {
      setVerifyError(null);
      if (verifyMode === "password") {
        await apiPost("/api/auth/verify-password", { password: verifyPassword }, token);
      } else {
        const pinRes = await apiPost<{ success: boolean; code?: string }>("/api/auth/verify-pin", { pin: verifyPin }, token);
        if (!pinRes.success && pinRes.code === "NO_PIN_CONFIGURED") {
          setVerifyError("No PIN configured for your account. Please use password verification.");
          return;
        }
      }
      const data = await apiGet<{ salary: number }>(`/api/staff/${staffDetail.id}/salary`, token);
      setSalaryValue(data.salary);
      setSalaryMasked(false);
      setSalaryCountdown(30);
      setSalaryOpen(false);
      setVerifyPassword("");
      setVerifyPin("");
    } catch (e) {
      setVerifyError(getApiErrorMessage(e, "Verification failed."));
    }
  };

  const startSalaryEdit = (): void => {
    if (!staffDetail) return;
    setSalaryEditing(true);
    setSalaryEditValue(salaryValue != null ? String(Math.round(salaryValue / 100)) : "");
  };

  const saveSalaryEdit = async (): Promise<void> => {
    if (!token || !staffDetail) return;
    const rupees = Number(salaryEditValue);
    if (!Number.isFinite(rupees) || rupees < 0) {
      showError("Enter a valid amount.");
      return;
    }
    try {
      await apiPut(`/api/staff/${staffDetail.id}/salary-shift`, { base_salary: Math.round(rupees * 100) }, token);
      showSuccess("Salary updated.");
      setSalaryEditing(false);
      setSalaryMasked(true);
      setSalaryValue(null);
    } catch (e) {
      showError(getApiErrorMessage(e, "Could not update salary."));
    }
  };

  const cancelSalaryEdit = (): void => {
    setSalaryEditing(false);
    setSalaryEditValue("");
  };

  const enterDetailEditMode = (): void => {
    if (!staffDetail) return;
    setDetailEditMode(true);
    setEditShift(staffDetail.shift ?? "");
  };

  const cancelDetailEdit = (): void => {
    setDetailEditMode(false);
    setEditShift(staffDetail?.shift ?? "");
    setSalaryEditing(false);
  };

  const saveDetailEdit = async (): Promise<void> => {
    if (!staffDetail || !token) return;
    const next = editShift === "" ? null : editShift;
    if (next === (staffDetail.shift ?? null)) {
      setDetailEditMode(false);
      return;
    }
    try {
      await apiPut(`/api/staff/${staffDetail.id}/salary-shift`, { shift: next }, token);
      const updatedDetail = { ...staffDetail, shift: next ?? null };
      setStaffDetail(updatedDetail);
      setStaff((prev) => prev.map((s) => (s.id === staffDetail.id ? { ...s, shift: next ?? null } : s)));
      showSuccess("Profile updated.");
      setDetailEditMode(false);
    } catch (e) {
      showError(getApiErrorMessage(e, "Could not update shift."));
    }
  };

  const decideLeave = async (id: number, action: "approve" | "reject"): Promise<void> => {
    if (!token || !staffDetail) return;
    try {
      await apiPut(`/api/leave-requests/${id}/${action}`, {}, token);
      // Refresh the leave list for the leave-requests section.
      const rows = await apiGet<LeaveRowDetail[]>(
        `/api/leave-requests?user_id=${staffDetail.id}&page=1&limit=50`,
        token
      );
      setDetailLeave(Array.isArray(rows) ? rows : []);
      if (action === "reject") {
        // Reject must clear any previously auto-created LEAVE attendance row for that date so
        // the cell goes back to neutral.
        const target = detailMonthLeaves.find((l) => l.id === id);
        if (target) {
          await apiDelete(
            `/api/attendance?user_id=${staffDetail.id}&date=${encodeURIComponent(target.date)}`,
            token
          );
        }
      }
      await refreshMonth();
      void loadStaff();
      showSuccess(action === "approve" ? "Leave approved." : "Leave rejected.");
    } catch (e) {
      showError(getApiErrorMessage(e, "Could not update leave request."));
    }
  };

  const markAttendance = async (
    userId: number,
    date: string,
    status: AttendanceStatus
  ): Promise<void> => {
    if (!token) return;
    const target =
      staff.find((m) => m.id === userId) ??
      (staffDetail?.id === userId ? staffDetail : null);
    if (target && isAdminStaff(target)) {
      showError("Attendance is not tracked for Admin accounts.");
      return;
    }
    try {
      await apiPost("/api/attendance", { user_id: userId, date, status }, token);
      // Refresh detail month if open for this user.
      if (staffDetail && staffDetail.id === userId) {
        await refreshMonth();
      }
      void loadStaff();
      showSuccess("Attendance updated.");
    } catch (e) {
      showError(getApiErrorMessage(e, "Could not update attendance."));
    }
  };

  const confirmDeleteWarning = async (): Promise<void> => {
    if (!token || !warningToDelete) return;
    try {
      await apiDelete(`/api/warnings/${warningToDelete.id}`, token);
      setDetailWarnings((prev) => prev.filter((w) => w.id !== warningToDelete.id));
      showSuccess("Warning deleted.");
    } catch (e) {
      showError(getApiErrorMessage(e, "Could not delete warning."));
    } finally {
      setWarningToDelete(null);
    }
  };

  // Staff list with attendance pill.
  const renderPill = (s: StaffMember): JSX.Element => {
    const att = s.today_attendance;
    const key: AttendanceStatus | "NONE" = att?.status ?? "NONE";
    const cfg = STATUS_PILL[key];
    const isLeave = key === "LEAVE";
    const adminAccount = isAdminStaff(s);
    const interactive = canManageAttendance && !isLeave && !adminAccount;
    const open = rowPillPopover?.staffId === s.id;
    const pill = (
      <span
        className={cn(
          "inline-flex h-7 min-w-[28px] items-center justify-center rounded-full px-2 text-xs font-semibold",
          cfg.cls,
          interactive && "cursor-pointer ring-1 ring-transparent hover:ring-fg-white/40",
          !interactive && "cursor-default"
        )}
        title={adminAccount ? "Attendance is not tracked for Admin accounts" : cfg.title}
        data-pill-trigger="1"
        onClick={(e) => {
          e.stopPropagation();
          if (!interactive) return;
          setRowPillPopover((cur) => (cur?.staffId === s.id ? null : { staffId: s.id }));
        }}
      >
        {cfg.letter}
      </span>
    );
    return (
      <span className="relative">
        {adminAccount ? (
          <Tooltip>
            <TooltipTrigger asChild>{pill}</TooltipTrigger>
            <TooltipContent>Attendance is not tracked for Admin accounts.</TooltipContent>
          </Tooltip>
        ) : isLeave ? (
          <Tooltip>
            <TooltipTrigger asChild>{pill}</TooltipTrigger>
            <TooltipContent>Leave approved for today.</TooltipContent>
          </Tooltip>
        ) : (
          pill
        )}
        {open ? (
          <span
            data-pill-popover="1"
            className="absolute right-0 top-full z-30 mt-1 flex min-w-[200px] flex-col gap-1 rounded-md border border-bg-modal bg-bg-card p-2 shadow-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="px-1 text-xs text-fg-muted">Today's status: {cfg.title}</p>
            <Button
              size="sm"
              className="bg-[#7ED99F] text-black hover:brightness-110"
              onClick={() => {
                void markAttendance(s.id, todayKey(), "PRESENT");
                setRowPillPopover(null);
              }}
            >
              Present
            </Button>
            <Button
              size="sm"
              className="bg-[#F0D080] text-black hover:brightness-110"
              onClick={() => {
                void markAttendance(s.id, todayKey(), "HALF_DAY");
                setRowPillPopover(null);
              }}
            >
              Half Day
            </Button>
            <Button
              size="sm"
              className="bg-[#F07070] text-black hover:brightness-110"
              onClick={() => {
                void markAttendance(s.id, todayKey(), "ABSENT");
                setRowPillPopover(null);
              }}
            >
              Absent
            </Button>
          </span>
        ) : null}
      </span>
    );
  };

  // Compute calendar grid
  const monthDays = useMemo(() => {
    const y = detailMonth.getFullYear();
    const m = detailMonth.getMonth();
    const total = new Date(y, m + 1, 0).getDate();
    const first = new Date(y, m, 1).getDay(); // Sun=0..Sat=6
    // Treat Mon as start of week (1..0 wrap).
    const monStart = (first + 6) % 7;
    const cells: Array<Date | null> = [];
    for (let i = 0; i < monStart; i++) cells.push(null);
    for (let i = 1; i <= total; i++) cells.push(new Date(y, m, i));
    while (cells.length % 7 !== 0) cells.push(null);
    return cells;
  }, [detailMonth]);

  const attendanceMap = useMemo(() => {
    const m = new Map<string, AttendanceRow>();
    for (const r of detailAttendance) m.set(r.date, r);
    return m;
  }, [detailAttendance]);

  // Map of pending leave requests by date (only PENDING — these need a dashed blue border).
  const pendingLeaveMap = useMemo(() => {
    const m = new Map<string, MonthLeaveItem>();
    for (const l of detailMonthLeaves) {
      if (l.status === "PENDING") m.set(l.date, l);
    }
    return m;
  }, [detailMonthLeaves]);

  const monthSummary = useMemo(() => {
    const base = { PRESENT: 0, ABSENT: 0, HALF_DAY: 0, LEAVE: 0 };
    for (const r of detailAttendance) base[r.status] += 1;
    return base;
  }, [detailAttendance]);

  const today = todayKey();
  const isFutureMonth = monthKey(detailMonth) > monthKey(new Date());
  const minMonth = (() => {
    const d = new Date();
    d.setFullYear(d.getFullYear() - 3);
    return monthKey(new Date(d.getFullYear(), d.getMonth(), 1));
  })();
  const canGoPrevMonth = monthKey(detailMonth) > minMonth;
  const canGoNextMonth = !isFutureMonth && monthKey(detailMonth) < monthKey(new Date());

  const visibleLeave = detailLeaveExpanded ? detailLeave : detailLeave.slice(0, 5);

  const staffPanel = (
    <div>
      <div className="mb-4 flex justify-end">
        {canManageStaff ? (
          <Button type="button" className="bg-accent hover:brightness-110" onClick={openAddStaff}>
            <UserPlus className="mr-2 h-4 w-4" />
            Add Staff
          </Button>
        ) : null}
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
                onClick={() => openStaffDetail(s)}
                className={cn(
                  "flex cursor-pointer flex-wrap items-center gap-3 rounded-lg border border-bg-modal bg-bg-card px-4 py-3",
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
                {!inactive ? renderPill(s) : null}
                {canManageStaff && s.isActive === 1 ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={(e) => {
                      e.stopPropagation();
                      tryDeactivate(s);
                    }}
                  >
                    <UserX className="h-4 w-4 text-fg-red" />
                  </Button>
                ) : canManageStaff ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={(e) => {
                      e.stopPropagation();
                      setReactivateTarget(s);
                    }}
                  >
                    <UserCheck className="h-4 w-4 text-fg-green" />
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      {/* Issue a Warning panel — at the bottom of the Staff tab content. */}
      {canCreateWarning || isAdmin ? (
        <div className="mt-6 rounded-lg border border-fg-red/40 bg-bg-card p-3">
          <p className="mb-2 text-sm font-semibold text-[#F07070]">Issue a Warning</p>
          <div className="grid gap-2 md:grid-cols-4">
            <select
              className="rounded-md border border-bg-modal bg-bg-card px-3 py-2 text-fg-white"
              value={bottomWarnUserId}
              onChange={(e) => setBottomWarnUserId(e.target.value)}
            >
              <option value="">Select staff</option>
              {staff
                .filter((s) => s.isActive === 1 && s.roleKey !== "ADMIN" && s.roleName !== "Admin")
                .map((s) => (
                  <option key={s.id} value={String(s.id)}>
                    {s.name}
                  </option>
                ))}
            </select>
            <select
              className="rounded-md border border-bg-modal bg-bg-card px-3 py-2 text-fg-white"
              value={bottomWarnSeverity}
              onChange={(e) => setBottomWarnSeverity(e.target.value as "LOW" | "MEDIUM" | "HIGH")}
            >
              <option value="LOW">LOW</option>
              <option value="MEDIUM">MEDIUM</option>
              <option value="HIGH">HIGH</option>
            </select>
            <Input
              value={bottomWarnMessage}
              onChange={(e) => setBottomWarnMessage(e.target.value)}
              placeholder="Warning message"
            />
            <Button
              type="button"
              className="bg-[#F07070] text-black hover:brightness-110"
              onClick={() => void issueWarningFromBottom()}
            >
              Issue Warning
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );

  const rolesPanel = (
    <div>
      <div className="mb-4 flex justify-end">
        <Button type="button" onClick={() => openRoleModal("add")} disabled={!canManageRoles}>
          Add Role
        </Button>
      </div>
      {loadingRoles ? (
        <div className="h-32 animate-pulse rounded-lg bg-bg-modal" />
      ) : (
        <ul className="space-y-2">
          {roles
            .filter((r) => !(currentUser?.roleName === "Manager" && r.roleKey === "ADMIN"))
            .map((r) => (
              <li
                key={r.id}
                className="flex flex-wrap items-center gap-3 rounded-lg border border-bg-modal bg-bg-card px-4 py-3"
              >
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
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => openRoleModal("edit", r)}
                  disabled={!canManageRoles}
                >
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
                    disabled={!canManageRoles}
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

      {/* Staff Detail Modal — single scrollable, two-column layout. */}
      <Dialog.Root open={staffDetail !== null} onOpenChange={(o) => { if (!o) setStaffDetail(null); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[80] bg-bg-modal/70" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[90] max-h-[92vh] w-[95vw] max-w-5xl -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-xl">
            {staffDetail ? (
              <>
                {/* Header */}
                <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <Dialog.Title className="text-2xl font-semibold text-fg-white">{staffDetail.name}</Dialog.Title>
                    <p className="text-sm text-fg-muted">@{staffDetail.username}</p>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <Badge className={roleBadgeVariant(staffDetail.roleName).className}>{staffDetail.roleName}</Badge>
                      {staffDetail.isActive === 1 ? (
                        <Badge className="border-fg-green/40 bg-fg-green/15 text-fg-green">Active</Badge>
                      ) : (
                        <Badge className="border-fg-red/40 bg-fg-red/15 text-fg-red">Inactive</Badge>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {canManageStaff && !detailEditMode ? (
                      <>
                        <Button variant="secondary" size="sm" onClick={enterDetailEditMode}>
                          <Pencil className="mr-1 h-4 w-4" />
                          Edit
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => openEditStaff(staffDetail)}
                          title="Edit name, username, role, and PIN"
                        >
                          More…
                        </Button>
                      </>
                    ) : null}
                    {canManageStaff && detailEditMode ? (
                      <>
                        <Button size="sm" className="bg-accent text-fg-white hover:brightness-110" onClick={() => void saveDetailEdit()}>
                          <Check className="mr-1 h-4 w-4" />
                          Save
                        </Button>
                        <Button variant="secondary" size="sm" onClick={cancelDetailEdit}>
                          Cancel
                        </Button>
                      </>
                    ) : null}
                    {canManageStaff && !detailEditMode && staffDetail.isActive === 1 ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        className="border border-fg-red/40 text-fg-red hover:bg-fg-red/10"
                        onClick={() => tryDeactivate(staffDetail)}
                      >
                        Deactivate
                      </Button>
                    ) : null}
                    <Button variant="secondary" size="sm" onClick={() => setStaffDetail(null)}>
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                </div>

                {/* Body: two columns */}
                <div className="grid gap-6 md:grid-cols-[260px_1fr]">
                  {/* Left column: static profile */}
                  <div className="space-y-4 rounded-lg border border-bg-modal bg-bg-card p-4">
                    <div>
                      <Label className="text-fg-muted">Role</Label>
                      <p className="text-fg-white">{staffDetail.roleName}</p>
                    </div>
                    <div>
                      <Label className="text-fg-muted">Branch</Label>
                      <p className="text-fg-white">{branchName ?? "—"}</p>
                    </div>
                    {staffDetail.roleKey === "KITCHEN_STAFF" ? (
                      <div>
                        <Label className="text-fg-muted">Assigned Kitchen</Label>
                        <p className={staffDetail.kitchenName ? "text-fg-white" : "text-fg-muted"}>
                          {staffDetail.kitchenName ?? "Unassigned"}
                        </p>
                      </div>
                    ) : null}
                    <div>
                      <Label className="text-fg-muted">Shift</Label>
                      {detailEditMode ? (
                        <select
                          className="mt-1 w-full rounded-md border border-bg-modal bg-bg-card px-3 py-2 text-fg-white"
                          value={editShift}
                          onChange={(e) => setEditShift(e.target.value)}
                        >
                          <option value="">Not assigned</option>
                          {SHIFT_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <p className={staffDetail.shift ? "text-fg-white" : "text-fg-muted"}>
                          {staffDetail.shift ? SHIFT_LABEL[staffDetail.shift] ?? staffDetail.shift : "Not assigned"}
                        </p>
                      )}
                    </div>
                    <div>
                      <Label className="text-fg-muted">Salary</Label>
                      {salaryEditing ? (
                        <div className="flex items-center gap-2">
                          <Input
                            value={salaryEditValue}
                            onChange={(e) => setSalaryEditValue(e.target.value.replace(/[^\d]/g, ""))}
                            placeholder="Amount in ₹"
                            className="max-w-[140px]"
                            onKeyDown={(e) => {
                              if (e.key === "Enter") void saveSalaryEdit();
                              if (e.key === "Escape") cancelSalaryEdit();
                            }}
                          />
                          <Button size="sm" variant="secondary" onClick={() => void saveSalaryEdit()}>
                            <Check className="h-4 w-4 text-fg-green" />
                          </Button>
                          <Button size="sm" variant="secondary" onClick={cancelSalaryEdit}>
                            <X className="h-4 w-4" />
                          </Button>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-fg-white">
                            {salaryMasked || salaryValue == null
                              ? "₹ ****"
                              : `₹ ${Math.round(salaryValue / 100).toLocaleString("en-IN")}`}
                          </span>
                          {salaryMasked ? (
                            <Button variant="secondary" size="sm" onClick={() => setSalaryOpen(true)}>
                              <Eye className="h-4 w-4" />
                            </Button>
                          ) : (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => {
                                setSalaryMasked(true);
                                setSalaryValue(null);
                              }}
                            >
                              <EyeOff className="h-4 w-4" />
                            </Button>
                          )}
                          {isAdmin && detailEditMode ? (
                            <Button variant="secondary" size="sm" onClick={startSalaryEdit} title="Edit salary">
                              <Pencil className="h-4 w-4" />
                            </Button>
                          ) : null}
                          {!salaryMasked ? (
                            <span className="text-xs text-fg-muted">Hiding in {salaryCountdown}s</span>
                          ) : null}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Right column: stacked sections */}
                  <div className="space-y-6">
                    {/* Attendance section */}
                    <section>
                      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                        <h3 className="text-lg font-semibold text-fg-white">Attendance</h3>
                        <div className="flex items-center gap-2">
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={!canGoPrevMonth}
                            onClick={() =>
                              setDetailMonth(new Date(detailMonth.getFullYear(), detailMonth.getMonth() - 1, 1))
                            }
                          >
                            <ChevronLeft className="h-4 w-4" />
                          </Button>
                          <span className="min-w-[140px] text-center font-medium text-fg-white">
                            {detailMonth.toLocaleString("default", { month: "long", year: "numeric" })}
                          </span>
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={!canGoNextMonth}
                            onClick={() =>
                              setDetailMonth(new Date(detailMonth.getFullYear(), detailMonth.getMonth() + 1, 1))
                            }
                          >
                            <ChevronRight className="h-4 w-4" />
                          </Button>
                        </div>
                      </div>

                      {/* Calendar grid */}
                      <div className="grid grid-cols-7 gap-1 text-center text-xs text-fg-muted">
                        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
                          <div key={d} className="py-1">
                            {d}
                          </div>
                        ))}
                      </div>
                      <div className="grid grid-cols-7 gap-1">
                        {monthDays.map((d, idx) => {
                          if (!d) return <div key={`pad-${idx}`} className="h-10" />;
                          const k = dayKey(d);
                          const att = attendanceMap.get(k);
                          const pendingLeave = pendingLeaveMap.get(k);
                          const isFuture = k > today;
                          const isApprovedLeave = att?.status === "LEAVE";
                          const cfgKey: AttendanceStatus | "NONE" = att?.status ?? "NONE";
                          const cfg = STATUS_PILL[cfgKey];

                          // The cell is interactive (clickable) when:
                          // - the user can manage attendance, AND
                          // - the date is not in the future, AND
                          // - either there is a pending leave OR the cell isn't already an
                          //   approved leave (because approved leave isn't editable from here).
                          const detailIsAdmin = staffDetail ? isAdminStaff(staffDetail) : false;
                          const interactive =
                            canManageAttendance &&
                            !detailIsAdmin &&
                            !isFuture &&
                            (Boolean(pendingLeave) || !isApprovedLeave);
                          const canApproveLeave = canManageLeave && Boolean(pendingLeave);
                          const open = calPopover?.date === k;

                          const titleText = isApprovedLeave
                            ? "Leave approved for this date."
                            : pendingLeave
                              ? canApproveLeave
                                ? "Pending leave request — click to approve or reject."
                                : "Pending leave request"
                              : att
                                ? cfg.title
                                : isFuture
                                  ? "Future"
                                  : "Not marked";

                          const handleCellClick = (): void => {
                            if (!interactive) return;
                            if (pendingLeave) {
                              if (!canApproveLeave) return;
                              setCalPopover((cur) =>
                                cur?.date === k && cur.mode === "leave"
                                  ? null
                                  : { date: k, mode: "leave", leaveRequestId: pendingLeave.id }
                              );
                              return;
                            }
                            if (isApprovedLeave) return; // Already handled above; defensive guard.
                            setCalPopover((cur) =>
                              cur?.date === k && cur.mode === "attendance" ? null : { date: k, mode: "attendance" }
                            );
                          };

                          return (
                            <span key={k} className="relative">
                              <button
                                type="button"
                                disabled={!interactive}
                                data-cal-trigger="1"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleCellClick();
                                }}
                                className={cn(
                                  "flex h-10 w-full flex-col items-center justify-center rounded text-xs",
                                  att ? cfg.cls : "bg-bg-page text-fg-muted",
                                  pendingLeave && !isApprovedLeave && "border-2 border-dashed border-[#7EC8E3]",
                                  isFuture && "opacity-50",
                                  interactive ? "cursor-pointer hover:ring-1 hover:ring-fg-white/40" : "cursor-default"
                                )}
                                title={titleText}
                              >
                                <span className="font-medium">{d.getDate()}</span>
                                {att ? <span className="text-[10px] font-bold">{cfg.letter}</span> : null}
                                {!att && pendingLeave ? (
                                  <span className="text-[9px] font-semibold text-[#7EC8E3]">!</span>
                                ) : null}
                              </button>
                              {open && calPopover?.mode === "attendance" ? (
                                <span
                                  data-cal-popover="1"
                                  className="absolute left-1/2 top-full z-30 mt-1 flex min-w-[160px] -translate-x-1/2 flex-col gap-1 rounded-md border border-bg-modal bg-bg-card p-2 shadow-lg"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <p className="px-1 text-xs text-fg-muted">{fmtDateShort(k)}</p>
                                  <Button
                                    size="sm"
                                    className="bg-[#7ED99F] text-black hover:brightness-110"
                                    onClick={() => {
                                      void markAttendance(staffDetail.id, k, "PRESENT");
                                      setCalPopover(null);
                                    }}
                                  >
                                    Present
                                  </Button>
                                  <Button
                                    size="sm"
                                    className="bg-[#F0D080] text-black hover:brightness-110"
                                    onClick={() => {
                                      void markAttendance(staffDetail.id, k, "HALF_DAY");
                                      setCalPopover(null);
                                    }}
                                  >
                                    Half Day
                                  </Button>
                                  <Button
                                    size="sm"
                                    className="bg-[#F07070] text-black hover:brightness-110"
                                    onClick={() => {
                                      void markAttendance(staffDetail.id, k, "ABSENT");
                                      setCalPopover(null);
                                    }}
                                  >
                                    Absent
                                  </Button>
                                </span>
                              ) : null}
                              {open && calPopover?.mode === "leave" ? (
                                <span
                                  data-cal-popover="1"
                                  className="absolute left-1/2 top-full z-30 mt-1 flex min-w-[220px] -translate-x-1/2 flex-col gap-1 rounded-md border border-bg-modal bg-bg-card p-3 shadow-lg"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <p className="text-xs text-fg-muted">
                                    Leave requested for <span className="font-medium text-fg-white">{fmtDateShort(k)}</span>.
                                  </p>
                                  <p className="text-xs text-fg-muted">Approve or reject?</p>
                                  <div className="mt-1 flex gap-2">
                                    <Button
                                      size="sm"
                                      className="flex-1 bg-[#7ED99F] text-black hover:brightness-110"
                                      onClick={() => {
                                        const id = calPopover.mode === "leave" ? calPopover.leaveRequestId : null;
                                        setCalPopover(null);
                                        if (id != null) void decideLeave(id, "approve");
                                      }}
                                    >
                                      Approve
                                    </Button>
                                    <Button
                                      size="sm"
                                      className="flex-1 bg-[#F07070] text-black hover:brightness-110"
                                      onClick={() => {
                                        const id = calPopover.mode === "leave" ? calPopover.leaveRequestId : null;
                                        setCalPopover(null);
                                        if (id != null) void decideLeave(id, "reject");
                                      }}
                                    >
                                      Reject
                                    </Button>
                                  </div>
                                </span>
                              ) : null}
                            </span>
                          );
                        })}
                      </div>

                      {/* Calendar legend */}
                      <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-fg-muted">
                        <span className="inline-flex items-center gap-1">
                          <span className="inline-block h-3 w-3 rounded bg-[#7ED99F]" /> Present
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span className="inline-block h-3 w-3 rounded bg-[#F0D080]" /> Half Day
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span className="inline-block h-3 w-3 rounded bg-[#F07070]" /> Absent
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span className="inline-block h-3 w-3 rounded bg-[#7EC8E3]" /> Leave
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span className="inline-block h-3 w-3 rounded border-2 border-dashed border-[#7EC8E3]" /> Pending leave
                        </span>
                      </div>

                      <p className="mt-3 text-sm text-fg-muted">
                        {detailMonth.toLocaleString("default", { month: "long", year: "numeric" })} —{" "}
                        {monthSummary.PRESENT} Present · {monthSummary.ABSENT} Absent · {monthSummary.HALF_DAY} Half
                        Day · {monthSummary.LEAVE} Leave.
                      </p>

                      {/* Log table */}
                      <div className="mt-4 max-h-[280px] overflow-y-auto rounded-lg border border-bg-modal">
                        <table className="w-full text-sm">
                          <thead className="sticky top-0 bg-bg-card text-fg-muted">
                            <tr>
                              <th className="px-3 py-2 text-left">Date</th>
                              <th className="px-3 py-2 text-left">Status</th>
                              <th className="px-3 py-2 text-left">Marked By</th>
                              <th className="px-3 py-2 text-left">Note</th>
                            </tr>
                          </thead>
                          <tbody>
                            {detailAttendance.length === 0 ? (
                              <tr>
                                <td colSpan={4} className="px-3 py-3 text-center text-fg-muted">
                                  No attendance records for this month.
                                </td>
                              </tr>
                            ) : (
                              [...detailAttendance]
                                .sort((a, b) => (a.date < b.date ? 1 : -1))
                                .map((r) => {
                                  const cfg = STATUS_PILL[r.status as AttendanceStatus];
                                  return (
                                    <tr key={r.date} className="border-t border-bg-modal">
                                      <td className="px-3 py-2 text-fg-white">{fmtDateShort(r.date)}</td>
                                      <td className="px-3 py-2">
                                        <Badge className={cfg?.cls ?? ""}>{cfg?.title ?? r.status}</Badge>
                                      </td>
                                      <td className="px-3 py-2 text-fg-muted">{r.marked_by_name ?? "—"}</td>
                                      <td className="px-3 py-2 text-fg-muted">{r.notes ?? "—"}</td>
                                    </tr>
                                  );
                                })
                            )}
                          </tbody>
                        </table>
                      </div>
                    </section>

                    <div className="border-t border-bg-modal" />

                    {/* Leave Requests section */}
                    <section>
                      <h3 className="mb-3 text-lg font-semibold text-fg-white">Leave Requests</h3>
                      {detailLeave.length === 0 ? (
                        <p className="text-fg-muted">No leave requests</p>
                      ) : (
                        <div className="space-y-2">
                          {visibleLeave.map((r) => (
                            <div
                              key={r.id}
                              className="flex flex-wrap items-center gap-3 rounded-lg border border-bg-modal bg-bg-card px-3 py-2"
                            >
                              <span className="font-medium text-fg-white">{fmtDateShort(r.date)}</span>
                              <Badge className="border border-fg-blue/40 bg-fg-blue/15 text-fg-blue">
                                {r.leaveType === "FULL_DAY" ? "Full Day" : "Half Day"}
                              </Badge>
                              <Badge
                                className={
                                  r.status === "PENDING"
                                    ? "border border-fg-yellow/40 bg-fg-yellow/15 text-fg-yellow"
                                    : r.status === "APPROVED"
                                      ? "border border-fg-green/40 bg-fg-green/15 text-fg-green"
                                      : "border border-fg-red/40 bg-fg-red/15 text-fg-red"
                                }
                              >
                                {r.status}
                              </Badge>
                              {r.reason ? (
                                <span className="ml-2 text-sm text-fg-muted">— {r.reason}</span>
                              ) : null}
                              {canManageLeave && r.status === "PENDING" ? (
                                <div className="ml-auto flex gap-2">
                                  <Button
                                    size="sm"
                                    className="bg-[#7ED99F] text-black hover:brightness-110"
                                    onClick={() => void decideLeave(r.id, "approve")}
                                  >
                                    Approve
                                  </Button>
                                  <Button
                                    size="sm"
                                    className="bg-[#F07070] text-black hover:brightness-110"
                                    onClick={() => void decideLeave(r.id, "reject")}
                                  >
                                    Reject
                                  </Button>
                                </div>
                              ) : null}
                            </div>
                          ))}
                          {detailLeave.length > 5 ? (
                            <button
                              type="button"
                              className="text-sm text-fg-blue hover:underline"
                              onClick={() => setDetailLeaveExpanded((v) => !v)}
                            >
                              {detailLeaveExpanded ? "Show less" : `View all (${detailLeave.length})`}
                            </button>
                          ) : null}
                        </div>
                      )}
                    </section>

                    <div className="border-t border-bg-modal" />

                    {/* Warnings section */}
                    <section>
                      <h3 className="mb-3 text-lg font-semibold text-fg-white">Warnings</h3>
                      {detailWarnings.length === 0 ? (
                        <p className="text-fg-muted">No warnings on record</p>
                      ) : (
                        <div className="space-y-2">
                          {detailWarnings.map((w) => (
                            <div
                              key={w.id}
                              className="flex items-start justify-between gap-3 rounded-lg border border-bg-modal bg-bg-card p-3"
                            >
                              <div className="min-w-0">
                                <Badge
                                  className={
                                    w.severity === "LOW"
                                      ? "bg-[#7EC8E3] text-black"
                                      : w.severity === "MEDIUM"
                                        ? "bg-[#F0D080] text-black"
                                        : "bg-[#F07070] text-black"
                                  }
                                >
                                  {w.severity}
                                </Badge>
                                <p className="mt-1 text-fg-white">{w.message}</p>
                                <p className="text-xs text-fg-muted">
                                  Issued by {w.issuerName ?? "—"}
                                  {w.createdAt ? ` • ${fmtDateTime(w.createdAt)}` : ""}
                                </p>
                              </div>
                              {isAdmin ? (
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  onClick={() => setWarningToDelete(w)}
                                  title="Delete warning"
                                >
                                  <Trash2 className="h-4 w-4 text-fg-red" />
                                </Button>
                              ) : null}
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Inline issue warning (per-person) — never offered against an Admin. */}
                      {canCreateWarning && staffDetail.roleKey !== "ADMIN" && staffDetail.roleName !== "Admin" ? (
                        <div className="mt-4 rounded-lg border border-fg-red/40 bg-bg-card p-3">
                          <p className="mb-2 text-sm font-semibold text-[#F07070]">Issue Warning to {staffDetail.name}</p>
                          <div className="grid gap-2 md:grid-cols-3">
                            <select
                              className="rounded-md border border-bg-modal bg-bg-card px-3 py-2 text-fg-white"
                              value={warnSeverity}
                              onChange={(e) => setWarnSeverity(e.target.value as "LOW" | "MEDIUM" | "HIGH")}
                            >
                              <option value="LOW">LOW</option>
                              <option value="MEDIUM">MEDIUM</option>
                              <option value="HIGH">HIGH</option>
                            </select>
                            <Input
                              className="md:col-span-2"
                              value={warnMessage}
                              onChange={(e) => setWarnMessage(e.target.value)}
                              placeholder="Warning message"
                            />
                            <Button
                              type="button"
                              className="bg-[#F07070] text-black hover:brightness-110 md:col-span-3"
                              onClick={() => void issueWarningInModal()}
                            >
                              Issue Warning
                            </Button>
                          </div>
                        </div>
                      ) : null}
                    </section>
                  </div>
                </div>
              </>
            ) : null}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Salary verify modal */}
      <Dialog.Root open={salaryOpen} onOpenChange={setSalaryOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[95] bg-black/50" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[100] w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-bg-modal bg-bg-card p-5">
            <Dialog.Title className="text-lg font-semibold text-fg-white">Verify identity to view salary</Dialog.Title>
            <Tabs value={verifyMode} onValueChange={(v) => setVerifyMode(v as "password" | "pin")} className="mt-3">
              <TabsList>
                <TabsTrigger value="password">Password</TabsTrigger>
                <TabsTrigger value="pin">PIN</TabsTrigger>
              </TabsList>
              <TabsContent value="password" className="mt-3">
                <Input
                  type="password"
                  value={verifyPassword}
                  onChange={(e) => setVerifyPassword(e.target.value)}
                  placeholder="Enter password"
                />
              </TabsContent>
              <TabsContent value="pin" className="mt-3">
                <Input
                  value={verifyPin}
                  onChange={(e) => setVerifyPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  placeholder="Enter PIN"
                />
              </TabsContent>
            </Tabs>
            {verifyError ? <p className="mt-2 text-sm text-fg-red">{verifyError}</p> : null}
            <div className="mt-4 flex gap-2">
              <Button variant="secondary" className="flex-1" onClick={() => setSalaryOpen(false)}>
                Cancel
              </Button>
              <Button className="flex-1" onClick={() => void verifyAndRevealSalary()}>
                Verify
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Add staff modal */}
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
              {showKitchenPicker ? (
                <div className="space-y-1.5">
                  <Label className="text-fg-white">Assigned Kitchen</Label>
                  <select
                    className="w-full rounded-md border border-bg-modal bg-bg-card px-3 py-2 text-fg-white"
                    value={formKitchenId}
                    onChange={(e) => setFormKitchenId(e.target.value)}
                  >
                    <option value="">Unassigned</option>
                    {kitchens.map((k) => (
                      <option key={k.id} value={String(k.id)}>
                        {k.name}
                      </option>
                    ))}
                  </select>
                  <p className="text-xs text-fg-muted">
                    Kitchen Staff only see KOTs routed to their kitchen. Unassigned staff see the empty state on the
                    Kitchen Display screen.
                  </p>
                </div>
              ) : null}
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

      {/* Edit staff modal */}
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
              {showKitchenPicker ? (
                <div className="space-y-1.5">
                  <Label className="text-fg-white">Assigned Kitchen</Label>
                  <select
                    className="w-full rounded-md border border-bg-modal bg-bg-card px-3 py-2 text-fg-white"
                    value={formKitchenId}
                    onChange={(e) => setFormKitchenId(e.target.value)}
                  >
                    <option value="">Unassigned</option>
                    {kitchens.map((k) => (
                      <option key={k.id} value={String(k.id)}>
                        {k.name}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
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

      {/* Role modal */}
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

      <ConfirmationModal
        open={warningToDelete !== null}
        title="Delete Warning"
        description="This warning will be permanently removed from the staff member's record. This action cannot be undone."
        destructive
        onCancel={() => setWarningToDelete(null)}
        onConfirm={() => void confirmDeleteWarning()}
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
