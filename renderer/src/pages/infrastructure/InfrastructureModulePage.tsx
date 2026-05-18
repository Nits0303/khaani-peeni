import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Power, PowerOff, Trash2, X } from "lucide-react";
import { ApiError, apiDelete, apiGet, apiPatch, apiPost, apiPut } from "@renderer/lib/api";
import type { InfrastructureLayoutResponse, LayoutBanquet, LayoutFloor, LayoutTable } from "@renderer/lib/infrastructure-layout-types";
import { FloorPlanStage, type FloorPlanStageHandle } from "@renderer/components/floor-plan/FloorPlanStage";
import { ensureRealtimeConnected, subscribeRealtimeEvent } from "@renderer/lib/realtime";
import { useAuthStore } from "@renderer/stores/auth-store";
import { useToast } from "@renderer/hooks/useToast";
import { Button } from "@renderer/components/ui/button";
import { TextInput } from "@renderer/components/forms/TextInput";
import { NumberInput } from "@renderer/components/forms/NumberInput";
import { ConfirmationModal } from "@renderer/components/modals/ConfirmationModal";
import { InfoModal } from "@renderer/components/modals/InfoModal";
import type { TableListRow } from "@renderer/pages/settings/TableManagementSection";
import { cn } from "@renderer/lib/utils";
import { setInfrastructurePaletteDragImage } from "@renderer/lib/infrastructure-drag-preview";

const findTableInLayout = (data: InfrastructureLayoutResponse | null, tableId: number): LayoutTable | null => {
  if (!data) {
    return null;
  }
  for (const f of data.floors) {
    for (const s of f.sections) {
      const t = s.tables.find((x) => x.id === tableId);
      if (t) {
        return t;
      }
    }
  }
  return null;
};

const INFRA_PLACE_MIME = "application/x-khaani-infra-place";

const countFloorContents = (floor: LayoutFloor): { sections: number; tables: number; banquets: number } => {
  let tables = 0;
  let banquets = 0;
  for (const s of floor.sections) {
    tables += s.tables.length;
    banquets += s.banquets.length;
  }
  return { sections: floor.sections.length, tables, banquets };
};

/** Only active tables/banquets belong on the canvas (matches Orders view). */
const floorForCanvas = (floor: LayoutFloor | null): LayoutFloor | null => {
  if (!floor) {
    return null;
  }
  return {
    ...floor,
    sections: floor.sections
      .map((s) => ({
        ...s,
        tables: s.tables.filter((t) => t.is_active),
        banquets: s.banquets.filter((b) => b.is_active !== false),
      }))
      .filter((s) => s.tables.length > 0 || s.banquets.length > 0 || s.is_active !== false),
  };
};

const findBanquetInLayout = (data: InfrastructureLayoutResponse | null, banquetId: number): LayoutBanquet | null => {
  if (!data) {
    return null;
  }
  for (const f of data.floors) {
    for (const s of f.sections) {
      const b = s.banquets.find((x) => x.id === banquetId);
      if (b) {
        return b;
      }
    }
  }
  return null;
};

export const InfrastructureModulePage = (): JSX.Element => {
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);
  const { showError, showSuccess } = useToast();
  const [layout, setLayout] = useState<InfrastructureLayoutResponse | null>(null);
  const [activeFloorId, setActiveFloorId] = useState<number | null>(null);
  const [editMode, setEditMode] = useState(false);
  const [createMode, setCreateMode] = useState<"none" | "section" | "table" | "banquet">("none");
  const [selectedBanquetId, setSelectedBanquetId] = useState<number | null>(null);
  const [sectionNameDraft, setSectionNameDraft] = useState("");
  const [pendingSectionRect, setPendingSectionRect] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
  const [floorNameModalOpen, setFloorNameModalOpen] = useState(false);
  const [floorNameDraft, setFloorNameDraft] = useState("");
  const [floorCreateSubmitting, setFloorCreateSubmitting] = useState(false);
  const [floorDeleteTarget, setFloorDeleteTarget] = useState<LayoutFloor | null>(null);
  const [floorDeleting, setFloorDeleting] = useState(false);
  const [floorDisableTarget, setFloorDisableTarget] = useState<LayoutFloor | null>(null);
  const [floorActiveToggling, setFloorActiveToggling] = useState(false);
  const [canvasDropActive, setCanvasDropActive] = useState(false);

  const [editingTableId, setEditingTableId] = useState<number | null>(null);
  const [tableFormName, setTableFormName] = useState("");
  const [tableFormSeats, setTableFormSeats] = useState("");
  const [tableFormNameErr, setTableFormNameErr] = useState<string | undefined>();
  const [savingTable, setSavingTable] = useState(false);
  const [tableDeleteMeta, setTableDeleteMeta] = useState<TableListRow | null>(null);
  const [tableDeleteConfirmRow, setTableDeleteConfirmRow] = useState<TableListRow | null>(null);
  const [tableDeleting, setTableDeleting] = useState(false);
  const [tableDeleteBlockedOpen, setTableDeleteBlockedOpen] = useState(false);

  const [editingBanquetId, setEditingBanquetId] = useState<number | null>(null);
  const [banquetFormName, setBanquetFormName] = useState("");
  const [banquetFormCapacity, setBanquetFormCapacity] = useState("");
  const [savingBanquet, setSavingBanquet] = useState(false);
  const [banquetDeleteConfirmId, setBanquetDeleteConfirmId] = useState<number | null>(null);
  const [banquetDeleting, setBanquetDeleting] = useState(false);

  const canEditLayout = user?.roleName === "Admin" || user?.roleName === "Manager";
  const floorPlanStageRef = useRef<FloorPlanStageHandle | null>(null);

  const withDraftPositions = useCallback(
    (serverData: InfrastructureLayoutResponse, draft: InfrastructureLayoutResponse | null): InfrastructureLayoutResponse => {
      // Only merge unsaved drag positions while already in edit mode — not when first entering it.
      if (!editMode || !draft) {
        return serverData;
      }
      const tablePos = new Map<number, { x: number; y: number }>();
      const banquetPos = new Map<number, { x: number; y: number; w: number; h: number }>();
      for (const f of draft.floors) {
        for (const s of f.sections) {
          for (const t of s.tables) {
            tablePos.set(t.id, { x: t.canvas_x, y: t.canvas_y });
          }
          for (const b of s.banquets) {
            banquetPos.set(b.id, { x: b.canvas_x, y: b.canvas_y, w: b.canvas_width, h: b.canvas_height });
          }
        }
      }
      return {
        ...serverData,
        floors: serverData.floors.map((f) => ({
          ...f,
          sections: f.sections.map((s) => ({
            ...s,
            tables: s.tables.map((t) => {
              const p = tablePos.get(t.id);
              return p ? { ...t, canvas_x: p.x, canvas_y: p.y } : t;
            }),
            banquets: s.banquets.map((b) => {
              const p = banquetPos.get(b.id);
              return p ? { ...b, canvas_x: p.x, canvas_y: p.y, canvas_width: p.w, canvas_height: p.h } : b;
            }),
          })),
        })),
      };
    },
    [editMode]
  );

  const fetchLayout = useCallback(
    async (options?: { preferFloorId?: number | null }): Promise<void> => {
      if (!token) {
        return;
      }
      try {
        const data = await apiGet<InfrastructureLayoutResponse>("/api/infrastructure/layout", token);
        setLayout((prev) => withDraftPositions(data, prev));
        const prefer = options?.preferFloorId;
        setActiveFloorId((prev) => {
          if (prefer != null && data.floors.some((f) => f.id === prefer)) {
            return prefer;
          }
          if (prev != null && data.floors.some((f) => f.id === prev)) {
            return prev;
          }
          return data.floors[0]?.id ?? null;
        });
      } catch (e) {
        showError(e instanceof ApiError ? e.message : "Could not load layout.");
      }
    },
    [token, showError, withDraftPositions, editMode]
  );

  useEffect(() => {
    void fetchLayout();
  }, [fetchLayout]);

  useEffect(() => {
    ensureRealtimeConnected();
    const refreshLayout = (): void => {
      if (editMode) {
        return;
      }
      void fetchLayout();
    };
    const off1 = subscribeRealtimeEvent("INFRASTRUCTURE_UPDATED", refreshLayout);
    // Sprint 26 — the Infrastructure canvas also reflects merge state colour.
    const off2 = subscribeRealtimeEvent("TABLES_MERGED", refreshLayout);
    const off3 = subscribeRealtimeEvent("TABLES_UNMERGED", refreshLayout);
    // Sprint 27 — Transfer Table also changes canvas colours (source freed,
    // destination becomes occupied) so the layout must refresh here too.
    const off4 = subscribeRealtimeEvent("TABLE_TRANSFERRED", refreshLayout);
    const off5 = subscribeRealtimeEvent("TABLE_TRANSFER_MERGED", refreshLayout);
    return () => {
      off1();
      off2();
      off3();
      off4();
      off5();
    };
  }, [fetchLayout, editMode]);

  const activeFloor = useMemo((): LayoutFloor | null => {
    if (!layout || activeFloorId === null) {
      return null;
    }
    return layout.floors.find((f) => f.id === activeFloorId) ?? null;
  }, [layout, activeFloorId]);

  const canvasFloor = useMemo(() => floorForCanvas(activeFloor), [activeFloor]);

  const setFloorActive = useCallback(
    async (floor: LayoutFloor, enable: boolean): Promise<void> => {
      if (!token) {
        return;
      }
      setFloorActiveToggling(true);
      try {
        await apiPatch<{ id: number; is_active: boolean }>(
          `/api/infrastructure/floors/${floor.id}/active`,
          { is_active: enable ? 1 : 0 },
          token
        );
        showSuccess(enable ? `Floor "${floor.name}" enabled.` : `Floor "${floor.name}" disabled.`);
        setFloorDisableTarget(null);
        await fetchLayout({ preferFloorId: floor.id });
      } catch (e) {
        showError(e instanceof ApiError ? e.message : "Could not update floor status.");
      } finally {
        setFloorActiveToggling(false);
      }
    },
    [token, showSuccess, showError, fetchLayout]
  );

  const tryToggleEdit = (): void => {
    if (!canEditLayout) {
      return;
    }
    if (layout && !layout.layout_edit.online) {
      showError("Layout editing requires an internet connection. Please reconnect to enable edit mode.");
      return;
    }
    const blockCount = layout?.layout_edit.active_orders_count ?? 0;
    if (blockCount > 0) {
      showError("Layout editing is not available while there are active orders. Please complete or cancel all active orders first.");
      return;
    }
    setCreateMode("none");
    setSelectedBanquetId(null);
    setEditingTableId(null);
    setEditingBanquetId(null);
    setTableDeleteConfirmRow(null);
    setBanquetDeleteConfirmId(null);
    setTableDeleteBlockedOpen(false);
    setTableFormName("");
    setTableFormSeats("");
    setTableFormNameErr(undefined);
    setTableDeleteMeta(null);
    setBanquetFormName("");
    setBanquetFormCapacity("");
    setEditMode((v) => !v);
  };

  const openCreateFloorModal = (): void => {
    if (!token || !editMode) {
      return;
    }
    const n = (layout?.floors.length ?? 0) + 1;
    setFloorNameDraft(`Floor ${n}`);
    setFloorNameModalOpen(true);
  };

  const handlePaletteDragStart =
    (kind: "table" | "banquet") =>
    (e: DragEvent<HTMLButtonElement>): void => {
      e.dataTransfer.setData(INFRA_PLACE_MIME, kind);
      e.dataTransfer.setData("text/plain", kind);
      e.dataTransfer.effectAllowed = "copy";
      const zoom = floorPlanStageRef.current?.getViewport().zoom ?? 1;
      setInfrastructurePaletteDragImage(e, kind, zoom);
      setCreateMode(kind);
    };

  const handlePaletteDragEnd = (): void => {
    setCanvasDropActive(false);
  };

  const handleCanvasDragOver = (e: DragEvent<HTMLDivElement>): void => {
    if (!editMode) {
      return;
    }
    const types = Array.from(e.dataTransfer.types);
    if (!types.includes(INFRA_PLACE_MIME) && !types.includes("text/plain")) {
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    setCanvasDropActive(true);
  };

  const handleCanvasDrop = (e: DragEvent<HTMLDivElement>): void => {
    e.preventDefault();
    setCanvasDropActive(false);
    if (!editMode) {
      return;
    }
    const kind = e.dataTransfer.getData(INFRA_PLACE_MIME);
    if (kind !== "table" && kind !== "banquet") {
      return;
    }
    const world = floorPlanStageRef.current?.clientToWorld(e.clientX, e.clientY);
    if (!world) {
      showError("Could not place on canvas. Try again.");
      return;
    }
    if (kind === "table") {
      void createTableAt(world);
    } else {
      void createBanquetAt(world);
    }
    setCreateMode("none");
  };

  const deleteFloor = async (): Promise<void> => {
    if (!token || !floorDeleteTarget) {
      return;
    }
    setFloorDeleting(true);
    try {
      await apiDelete(`/api/infrastructure/floors/${floorDeleteTarget.id}`, token);
      showSuccess(`Floor "${floorDeleteTarget.name}" deleted.`);
      const removedId = floorDeleteTarget.id;
      setFloorDeleteTarget(null);
      await fetchLayout(removedId === activeFloorId ? { preferFloorId: null } : { preferFloorId: activeFloorId });
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not delete floor.");
    } finally {
      setFloorDeleting(false);
    }
  };

  const submitCreateFloor = async (): Promise<void> => {
    if (!token || !editMode) {
      return;
    }
    const name = floorNameDraft.trim();
    if (!name) {
      showError("Floor name is required.");
      return;
    }
    setFloorCreateSubmitting(true);
    try {
      const resp = await apiPost<{ floor: { id: number; name: string } }>("/api/infrastructure/floors", { name }, token);
      const newId = resp?.floor?.id;
      showSuccess(`Floor '${name}' created.`);
      setFloorNameModalOpen(false);
      await fetchLayout(newId != null ? { preferFloorId: newId } : undefined);
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not create floor.");
    } finally {
      setFloorCreateSubmitting(false);
    }
  };

  const createSection = async (rect: { x: number; y: number; width: number; height: number }): Promise<void> => {
    if (activeFloor && !activeFloor.is_active) {
      showError("Enable this floor before adding sections.");
      return;
    }
    if (!token || !activeFloorId || !sectionNameDraft.trim()) {
      showError("Section name is required.");
      return;
    }
    try {
      console.info("[infra-editor] section create request", rect);
      await apiPost(
        "/api/infrastructure/sections",
        {
          floor_id: activeFloorId,
          name: sectionNameDraft.trim(),
          canvas_x: rect.x,
          canvas_y: rect.y,
          canvas_width: rect.width,
          canvas_height: rect.height,
        },
        token
      );
      showSuccess("Section created.");
      setCreateMode("none");
      setPendingSectionRect(null);
      setSectionNameDraft("");
      await fetchLayout();
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not create section.");
    }
  };

  const createTableAt = async (point: { x: number; y: number }): Promise<void> => {
    if (activeFloor && !activeFloor.is_active) {
      showError("Enable this floor before adding tables.");
      return;
    }
    if (!token || !activeFloorId) {
      showError("No active floor selected.");
      return;
    }
    const shape = "square";
    try {
      console.info("[infra-editor] table place request", { point, shape });
      await apiPost(
        "/api/infrastructure/tables",
        { floor_id: activeFloorId, canvas_x: point.x, canvas_y: point.y, shape },
        token
      );
      showSuccess("Table created.");
      setCreateMode("none");
      await fetchLayout();
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not create table.");
    }
  };

  const createBanquetAt = async (point: { x: number; y: number }): Promise<void> => {
    if (!token || !activeFloorId) {
      showError("No active floor selected.");
      return;
    }
    if (activeFloor && !activeFloor.is_active) {
      showError("Enable this floor before adding banquets.");
      return;
    }
    const floor = layout?.floors.find((f) => f.id === activeFloorId) ?? null;
    const banquetCount = floor ? floor.sections.reduce((sum, s) => sum + s.banquets.length, 0) : 0;
    const name = `Banquet ${banquetCount + 1}`;
    const capacity = 50;
    try {
      console.info("[infra-editor] banquet create request", point);
      await apiPost(
        "/api/infrastructure/banquets",
        { floor_id: activeFloorId, canvas_x: point.x, canvas_y: point.y, name, capacity },
        token
      );
      showSuccess("Banquet created.");
      setCreateMode("none");
      await fetchLayout();
    } catch (e) {
      if (e instanceof ApiError) {
        showError(`[${e.code}] ${e.message}`);
      } else {
        showError("Could not create banquet.");
      }
    }
  };

  const patchBanquetLocal = useCallback(
    (id: number, patch: { canvas_x?: number; canvas_y?: number; canvas_width?: number; canvas_height?: number }): void => {
      setLayout((prev) => {
        if (!prev) {
          return prev;
        }
        return {
          ...prev,
          floors: prev.floors.map((f) => ({
            ...f,
            sections: f.sections.map((s) => ({
              ...s,
              banquets: s.banquets.map((b) =>
                b.id === id
                  ? {
                      ...b,
                      canvas_x: patch.canvas_x ?? b.canvas_x,
                      canvas_y: patch.canvas_y ?? b.canvas_y,
                      canvas_width: patch.canvas_width ?? b.canvas_width,
                      canvas_height: patch.canvas_height ?? b.canvas_height,
                    }
                  : b
              ),
            })),
          })),
        };
      });
    },
    []
  );

  const moveBanquet = async (id: number, pos: { x: number; y: number }): Promise<void> => {
    if (!token) {
      return;
    }
    const b = layout?.floors.flatMap((f) => f.sections.flatMap((s) => s.banquets)).find((x) => x.id === id);
    if (!b) {
      return;
    }
    patchBanquetLocal(id, { canvas_x: pos.x, canvas_y: pos.y });
    try {
      await apiPut(
        `/api/infrastructure/banquets/${id}`,
        { canvas_x: pos.x, canvas_y: pos.y, canvas_width: b.canvas_width, canvas_height: b.canvas_height },
        token
      );
      console.info("[infra-editor] banquet moved", { id, ...pos });
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not move banquet.");
      await fetchLayout();
    }
  };

  const resizeBanquet = async (
    id: number,
    next: { x: number; y: number; width: number; height: number }
  ): Promise<void> => {
    if (!token) {
      return;
    }
    patchBanquetLocal(id, {
      canvas_x: next.x,
      canvas_y: next.y,
      canvas_width: next.width,
      canvas_height: next.height,
    });
    try {
      await apiPut(
        `/api/infrastructure/banquets/${id}`,
        { canvas_x: next.x, canvas_y: next.y, canvas_width: next.width, canvas_height: next.height },
        token
      );
      console.info("[infra-editor] banquet resized", { id, ...next });
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not resize banquet.");
      await fetchLayout();
    }
  };

  const clearTableEdit = useCallback((): void => {
    setEditingTableId(null);
    setTableFormName("");
    setTableFormSeats("");
    setTableFormNameErr(undefined);
    setTableDeleteMeta(null);
    setSavingTable(false);
  }, []);

  const clearBanquetEdit = useCallback((): void => {
    setEditingBanquetId(null);
    setBanquetFormName("");
    setBanquetFormCapacity("");
    setSelectedBanquetId(null);
    setSavingBanquet(false);
  }, []);

  useEffect(() => {
    if (!editMode) {
      clearTableEdit();
      clearBanquetEdit();
      setTableDeleteConfirmRow(null);
      setBanquetDeleteConfirmId(null);
      setTableDeleteBlockedOpen(false);
    }
  }, [editMode, clearTableEdit, clearBanquetEdit]);

  useEffect(() => {
    if (editingTableId == null || !token) {
      return;
    }
    let cancelled = false;
    void apiGet<TableListRow[]>("/api/tables", token)
      .then((list) => {
        if (!cancelled) {
          setTableDeleteMeta(list.find((r) => r.id === editingTableId) ?? null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setTableDeleteMeta(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [editingTableId, token]);

  const openTableEdit = (id: number): void => {
    const t = findTableInLayout(layout, id);
    if (!t || !t.is_active) {
      return;
    }
    setEditingTableId(id);
    setTableFormName(t.name);
    setTableFormSeats(String(t.seat_count));
    setTableFormNameErr(undefined);
  };

  const openBanquetEdit = (id: number): void => {
    const b = findBanquetInLayout(layout, id);
    if (!b || b.is_active === false) {
      return;
    }
    setEditingBanquetId(id);
    setSelectedBanquetId(id);
    setBanquetFormName(b.name);
    setBanquetFormCapacity(String(b.capacity));
  };

  const patchTableInLayout = (id: number, patch: { name?: string; seat_count?: number }): void => {
    setLayout((prev) => {
      if (!prev) {
        return prev;
      }
      return {
        ...prev,
        floors: prev.floors.map((f) => ({
          ...f,
          sections: f.sections.map((s) => ({
            ...s,
            tables: s.tables.map((t) => (t.id === id ? { ...t, ...patch } : t)),
          })),
        })),
      };
    });
  };

  const patchBanquetMetaLocal = (id: number, patch: { name?: string; capacity?: number }): void => {
    setLayout((prev) => {
      if (!prev) {
        return prev;
      }
      return {
        ...prev,
        floors: prev.floors.map((f) => ({
          ...f,
          sections: f.sections.map((s) => ({
            ...s,
            banquets: s.banquets.map((b) => (b.id === id ? { ...b, ...patch } : b)),
          })),
        })),
      };
    });
  };

  const saveTableEdit = async (): Promise<void> => {
    if (!token || editingTableId == null) {
      return;
    }
    setTableFormNameErr(undefined);
    const name = tableFormName.trim();
    if (!name) {
      setTableFormNameErr("Table name is required.");
      return;
    }
    const seats = Number.parseInt(tableFormSeats, 10);
    if (!Number.isFinite(seats) || seats < 1 || seats > 50) {
      showError("Seats must be between 1 and 50.");
      return;
    }
    setSavingTable(true);
    try {
      const updated = await apiPut<TableListRow>(`/api/tables/${editingTableId}`, { name, seats }, token);
      patchTableInLayout(editingTableId, { name: updated.name, seat_count: updated.seats });
      setTableDeleteMeta(updated);
      showSuccess("Table updated.");
      clearTableEdit();
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not update table.");
    } finally {
      setSavingTable(false);
    }
  };

  const saveBanquetEdit = async (): Promise<void> => {
    if (!token || editingBanquetId == null) {
      return;
    }
    const b = findBanquetInLayout(layout, editingBanquetId);
    if (!b || b.is_active === false) {
      showError("Banquet not found.");
      return;
    }
    const name = banquetFormName.trim();
    if (!name) {
      showError("Banquet name is required.");
      return;
    }
    const cap = Number.parseInt(banquetFormCapacity, 10);
    if (!Number.isInteger(cap) || cap < 1) {
      showError("Capacity must be a positive integer.");
      return;
    }
    setSavingBanquet(true);
    try {
      await apiPut(`/api/infrastructure/banquets/${editingBanquetId}`, {
        canvas_x: b.canvas_x,
        canvas_y: b.canvas_y,
        canvas_width: b.canvas_width,
        canvas_height: b.canvas_height,
        name,
        capacity: cap,
      }, token);
      patchBanquetMetaLocal(editingBanquetId, { name, capacity: cap });
      showSuccess("Banquet updated.");
      clearBanquetEdit();
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not update banquet.");
    } finally {
      setSavingBanquet(false);
    }
  };

  const onDeleteBanquetFromEditModal = (): void => {
    if (editingBanquetId == null) {
      return;
    }
    setBanquetDeleteConfirmId(editingBanquetId);
    setEditingBanquetId(null);
    setBanquetFormName("");
    setBanquetFormCapacity("");
    setSelectedBanquetId(null);
  };

  const onDeleteTableFromEditModal = (): void => {
    if (!tableDeleteMeta) {
      showError("Still loading table information. Try again in a moment.");
      return;
    }
    if (tableDeleteMeta.deleteScenario === "blocked") {
      setTableDeleteBlockedOpen(true);
      return;
    }
    setTableDeleteConfirmRow(tableDeleteMeta);
    setEditingTableId(null);
    setTableFormName("");
    setTableFormSeats("");
    setTableFormNameErr(undefined);
    setTableDeleteMeta(null);
  };

  const onConfirmDeleteTable = async (): Promise<void> => {
    if (!token || !tableDeleteConfirmRow) {
      return;
    }
    const rowId = tableDeleteConfirmRow.id;
    setTableDeleting(true);
    try {
      const res = await apiDelete<{ outcome: "deleted" | "disabled" }>(`/api/tables/${rowId}`, token);
      showSuccess(res.outcome === "deleted" ? "Table deleted." : "Table disabled.");
      setTableDeleteConfirmRow(null);
      clearTableEdit();
      await fetchLayout();
    } catch (e) {
      if (e instanceof ApiError && e.code === "TABLE_HAS_ACTIVE_ORDERS") {
        setTableDeleteConfirmRow(null);
        setTableDeleteBlockedOpen(true);
      } else {
        showError(e instanceof ApiError ? e.message : "Could not remove table.");
      }
    } finally {
      setTableDeleting(false);
    }
  };

  const onConfirmDeleteBanquet = async (): Promise<void> => {
    if (!token || banquetDeleteConfirmId == null) {
      return;
    }
    setBanquetDeleting(true);
    try {
      await apiDelete(`/api/infrastructure/banquets/${banquetDeleteConfirmId}`, token);
      showSuccess("Banquet deleted.");
      setBanquetDeleteConfirmId(null);
      clearBanquetEdit();
      await fetchLayout();
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not delete banquet.");
    } finally {
      setBanquetDeleting(false);
    }
  };

  const deleteSection = async (sectionId: number): Promise<void> => {
    if (!token) {
      return;
    }
    try {
      await apiDelete(`/api/infrastructure/sections/${sectionId}`, token);
      showSuccess("Section deleted.");
      await fetchLayout();
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not delete section.");
    }
  };

  const saveLayout = async (): Promise<void> => {
    if (!token || !layout || activeFloorId == null) {
      return;
    }
    const vp = floorPlanStageRef.current?.getViewport();
    const floorsPayload =
      vp != null
        ? layout.floors.map((f) =>
            f.id === activeFloorId
              ? { ...f, saved_zoom: vp.zoom, saved_pan_x: vp.panX, saved_pan_y: vp.panY }
              : f
          )
        : layout.floors;
    try {
      await apiPost("/api/infrastructure/save-layout", { floors: floorsPayload }, token);
      showSuccess("Layout saved successfully.");
      if (vp != null) {
        setLayout((prev) => {
          if (!prev) {
            return prev;
          }
          return {
            ...prev,
            floors: prev.floors.map((f) =>
              f.id === activeFloorId ? { ...f, saved_zoom: vp.zoom, saved_pan_x: vp.panX, saved_pan_y: vp.panY } : f
            ),
          };
        });
      }
      setEditMode(false);
      void fetchLayout();
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Save failed.");
    }
  };

  const moveTableLocal = (id: number, pos: { x: number; y: number }): void => {
    setLayout((prev) => {
      if (!prev) {
        return prev;
      }
      return {
        ...prev,
        floors: prev.floors.map((f) => ({
          ...f,
          sections: f.sections.map((s) => ({
            ...s,
            tables: s.tables.map((t) =>
              t.id === id
                ? {
                    ...t,
                    canvas_x: pos.x,
                    canvas_y: pos.y,
                  }
                : t
            ),
          })),
        })),
      };
    });
  };

  const tableDeleteTitle =
    tableDeleteConfirmRow?.deleteScenario === "soft" ? "Disable Table" : "Delete Table";
  const tableDeleteDescription =
    tableDeleteConfirmRow?.deleteScenario === "soft"
      ? "This table has historical order records and cannot be permanently deleted. It will be disabled and hidden from the Orders module. All historical records referencing this table will be preserved."
      : "This table has no order history. It will be permanently deleted and cannot be recovered.";

  return (
    <div className="relative flex min-h-0 flex-1 flex-col gap-0">
      {/*
        Page title removed — it's already shown in the global TopBar (`Infrastructure`).
        Only the edit/save action row is kept. When there are no actions to render (read-only
        users out of edit mode) this block collapses to nothing instead of a blank header bar.
      */}
      {(editMode || canEditLayout) ? (
        <div className="flex h-12 shrink-0 items-center justify-end gap-2 border-b border-bg-modal px-1">
          {editMode ? (
            <>
              <Button type="button" variant="secondary" size="sm" onClick={() => void fetchLayout()}>
                Reset to last saved
              </Button>
              <Button
                type="button"
                size="sm"
                className="bg-accent text-bg-page"
                disabled={!layout?.layout_edit.online || !layout?.layout_edit.can_save_layout}
                title={!layout?.layout_edit.online ? "Saving layout requires an internet connection." : undefined}
                onClick={() => void saveLayout()}
              >
                Save layout
              </Button>
            </>
          ) : null}
          {canEditLayout ? (
            <Button type="button" variant="secondary" size="sm" onClick={tryToggleEdit}>
              {editMode ? "Exit edit" : "Edit layout"}
            </Button>
          ) : null}
        </div>
      ) : null}

      {editMode ? (
        <div className="shrink-0 bg-accent px-3 py-2 text-sm font-medium text-bg-page">
          Edit Mode Active — Layout changes are not saved until you click Save Layout.
        </div>
      ) : null}

      {editMode && activeFloor && !activeFloor.is_active ? (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-bg-modal bg-bg-modal/40 px-3 py-2 text-sm text-fg-muted">
          <span>
            <span className="font-medium text-fg-white">{activeFloor.name}</span> is disabled. Its tables, banquets,
            and kitchens are hidden from Orders and will not receive KOTs.
          </span>
          {!activeFloor.is_default ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={floorActiveToggling}
              onClick={() => void setFloorActive(activeFloor, true)}
            >
              Enable floor
            </Button>
          ) : null}
        </div>
      ) : null}

      {editMode ? (
        <div className="flex h-11 shrink-0 items-center gap-2 border-b border-bg-modal px-2">
          <Button type="button" size="sm" variant={createMode === "section" ? "default" : "secondary"} onClick={() => setCreateMode((m) => (m === "section" ? "none" : "section"))}>
            Add Section
          </Button>
          <Button
            type="button"
            size="sm"
            variant={createMode === "table" ? "default" : "secondary"}
            draggable
            className="cursor-grab active:cursor-grabbing"
            onClick={() => setCreateMode((m) => (m === "table" ? "none" : "table"))}
            onDragStart={handlePaletteDragStart("table")}
            onDragEnd={handlePaletteDragEnd}
          >
            Add Table
          </Button>
          <Button
            type="button"
            size="sm"
            variant={createMode === "banquet" ? "default" : "secondary"}
            draggable
            className="cursor-grab active:cursor-grabbing"
            onClick={() => setCreateMode((m) => (m === "banquet" ? "none" : "banquet"))}
            onDragStart={handlePaletteDragStart("banquet")}
            onDragEnd={handlePaletteDragEnd}
          >
            Add Banquet
          </Button>
          {createMode !== "none" ? (
            <span className="text-xs text-fg-muted">
              {createMode === "section"
                ? "Click canvas to place, or drag to draw a section."
                : "Drag onto the canvas to place, or click the canvas once."}
            </span>
          ) : null}
        </div>
      ) : null}

      <div className="flex h-11 shrink-0 items-end gap-1 overflow-x-auto border-b border-bg-modal px-1">
        {(layout?.floors ?? []).map((f) => (
          <div
            key={f.id}
            className={cn(
              "flex shrink-0 items-center rounded-t-md transition-colors",
              f.id === activeFloorId ? "bg-accent text-bg-page" : "text-fg-muted hover:bg-bg-modal/50",
              !f.is_active && "opacity-60"
            )}
          >
            <button
              type="button"
              className="flex items-baseline gap-1 px-4 py-2 text-sm font-medium"
              onClick={() => setActiveFloorId(f.id)}
            >
              <span>{f.name}</span>
              {!f.is_active ? (
                <span
                  className={cn(
                    "rounded px-1 py-0.5 text-[10px] font-semibold uppercase",
                    f.id === activeFloorId ? "bg-black/15 text-bg-page" : "bg-bg-modal text-fg-muted"
                  )}
                >
                  Off
                </span>
              ) : null}
              {f.is_default ? (
                <span
                  className={cn(
                    "text-[10px] font-normal uppercase tracking-wide",
                    f.id === activeFloorId ? "text-bg-page/80" : "text-fg-muted"
                  )}
                >
                  Default
                </span>
              ) : null}
            </button>
            {editMode && canEditLayout && !f.is_default ? (
              <>
                <button
                  type="button"
                  className={cn(
                    "rounded p-1 transition-colors",
                    f.id === activeFloorId ? "hover:bg-black/10" : "hover:bg-bg-modal"
                  )}
                  aria-label={f.is_active ? `Disable ${f.name}` : `Enable ${f.name}`}
                  disabled={floorActiveToggling}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (f.is_active) {
                      setFloorDisableTarget(f);
                    } else {
                      void setFloorActive(f, true);
                    }
                  }}
                >
                  {f.is_active ? <Power className="h-3.5 w-3.5" /> : <PowerOff className="h-3.5 w-3.5" />}
                </button>
                <button
                  type="button"
                  className={cn(
                    "mr-1 rounded p-1 transition-colors",
                    f.id === activeFloorId ? "hover:bg-black/10" : "hover:bg-bg-modal"
                  )}
                  aria-label={`Delete ${f.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setFloorDeleteTarget(f);
                  }}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </>
            ) : null}
          </div>
        ))}
        {canEditLayout && editMode ? (
          <Button type="button" variant="ghost" size="sm" className="mb-0.5 shrink-0" onClick={() => openCreateFloorModal()}>
            + Floor
          </Button>
        ) : null}
      </div>

      <div
        className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-col",
          canvasDropActive && "ring-2 ring-inset ring-accent"
        )}
        onDragOver={handleCanvasDragOver}
        onDragLeave={() => setCanvasDropActive(false)}
        onDrop={handleCanvasDrop}
      >
        <FloorPlanStage
          ref={floorPlanStageRef}
          floor={canvasFloor}
          editMode={editMode}
          createMode={createMode}
          onCanvasClick={(p) => {
            if (!editMode) {
              return;
            }
            if (createMode === "table") {
              void createTableAt(p);
              return;
            }
            if (createMode === "banquet") {
              void createBanquetAt(p);
            }
          }}
          onSectionDrawn={(r) => {
            if (editMode && createMode === "section") {
              setPendingSectionRect(r);
              setSectionNameDraft("General");
            }
          }}
          onSectionDrawError={(message) => showError(message)}
          onBanquetClick={(id) => {
            if (editMode) {
              openBanquetEdit(id);
            } else {
              setSelectedBanquetId(id);
            }
          }}
          selectedBanquetId={selectedBanquetId}
          onBanquetMove={(id, pos) => void moveBanquet(id, pos)}
          onBanquetResize={(id, next) => void resizeBanquet(id, next)}
          onTableClick={(id) => {
            if (editMode) {
              openTableEdit(id);
            }
          }}
          onTableMove={(id, pos) => moveTableLocal(id, pos)}
          onBackgroundClick={() => {
            setSelectedBanquetId(null);
            setTableDeleteConfirmRow(null);
            setBanquetDeleteConfirmId(null);
            clearTableEdit();
            clearBanquetEdit();
          }}
          loadBanquetBookings={async (banquetId) => {
            if (!token) {
              return [];
            }
            const data = await apiGet<{ bookings: { startTime: string; endTime: string }[] }>(
              `/api/banquets/${banquetId}/bookings`,
              token
            );
            return (data.bookings ?? []).map((b) => ({ start_time: b.startTime, end_time: b.endTime }));
          }}
          onDeleteSectionClick={(sectionId) => void deleteSection(sectionId)}
        />
      </div>
      {floorNameModalOpen ? (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/40">
          <div className="w-full max-w-sm rounded-lg border border-bg-modal bg-bg-card p-4">
            <h3 className="text-sm font-semibold text-fg-white">New floor</h3>
            <p className="mt-2 text-xs text-fg-muted">
              Each floor has its own canvas. Tables, sections, and banquets you add here only appear on this floor.
            </p>
            <input
              className="mt-3 w-full rounded-md border border-bg-modal bg-bg-page px-3 py-2 text-sm text-fg-white outline-none"
              placeholder="e.g. Terrace"
              value={floorNameDraft}
              onChange={(e) => setFloorNameDraft(e.target.value)}
              disabled={floorCreateSubmitting}
            />
            <div className="mt-4 flex justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                disabled={floorCreateSubmitting}
                onClick={() => {
                  setFloorNameModalOpen(false);
                  setFloorNameDraft("");
                }}
              >
                Cancel
              </Button>
              <Button
                type="button"
                className="bg-accent text-fg-white"
                disabled={floorCreateSubmitting}
                onClick={() => void submitCreateFloor()}
              >
                Create
              </Button>
            </div>
          </div>
        </div>
      ) : null}
      {pendingSectionRect ? (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/40">
          <div className="w-full max-w-sm rounded-lg border border-bg-modal bg-bg-card p-4">
            <h3 className="text-sm font-semibold text-fg-white">Name Section</h3>
            <input
              className="mt-3 w-full rounded-md border border-bg-modal bg-bg-page px-3 py-2 text-sm text-fg-white outline-none"
              placeholder="e.g. General"
              value={sectionNameDraft}
              onChange={(e) => setSectionNameDraft(e.target.value)}
            />
            <div className="mt-4 flex justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setPendingSectionRect(null);
                  setSectionNameDraft("");
                }}
              >
                Cancel
              </Button>
              <Button
                type="button"
                className="bg-accent text-fg-white"
                onClick={() => void createSection(pendingSectionRect)}
              >
                Create
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      <Dialog.Root
        open={editingTableId != null}
        onOpenChange={(o) => {
          if (!o) {
            clearTableEdit();
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-xl focus:outline-none">
            <Dialog.Title className="text-lg font-semibold text-fg-white">Edit Table</Dialog.Title>
            <div className="mt-4 space-y-4">
              <TextInput
                id="infra-edit-table-name"
                label="Table Name"
                value={tableFormName}
                onChange={(e) => setTableFormName(e.target.value)}
                error={tableFormNameErr}
              />
              <p className="text-xs text-fg-muted">
                Renaming this table will not affect historical receipts and orders. They will continue to show the table name as it was at the time of the transaction.
              </p>
              <NumberInput
                id="infra-edit-table-seats"
                label="Seats"
                min={1}
                max={50}
                value={tableFormSeats}
                onChange={(e) => setTableFormSeats(e.target.value)}
              />
            </div>
            <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="gap-1.5 self-start text-fg-red hover:bg-fg-red/10 hover:text-fg-red"
                disabled={savingTable}
                onClick={() => onDeleteTableFromEditModal()}
              >
                <Trash2 className="h-4 w-4" />
                Delete table
              </Button>
              <div className="flex justify-end gap-2 sm:ml-auto">
                <Button type="button" variant="secondary" onClick={() => clearTableEdit()}>
                  Cancel
                </Button>
                <Button type="button" disabled={savingTable} onClick={() => void saveTableEdit()}>
                  Save Changes
                </Button>
              </div>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root
        open={editingBanquetId != null}
        onOpenChange={(o) => {
          if (!o) {
            clearBanquetEdit();
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-xl focus:outline-none">
            <Dialog.Title className="text-lg font-semibold text-fg-white">Edit Banquet</Dialog.Title>
            <div className="mt-4 space-y-4">
              <TextInput
                id="infra-edit-banquet-name"
                label="Banquet Name"
                value={banquetFormName}
                onChange={(e) => setBanquetFormName(e.target.value)}
              />
              <NumberInput
                id="infra-edit-banquet-capacity"
                label="Guest capacity"
                min={1}
                max={9999}
                value={banquetFormCapacity}
                onChange={(e) => setBanquetFormCapacity(e.target.value)}
              />
              <p className="text-xs text-fg-muted">Capacity is informational only and is not enforced when taking bookings.</p>
            </div>
            <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="gap-1.5 self-start text-fg-red hover:bg-fg-red/10 hover:text-fg-red"
                disabled={savingBanquet}
                onClick={() => onDeleteBanquetFromEditModal()}
              >
                <Trash2 className="h-4 w-4" />
                Delete banquet
              </Button>
              <div className="flex justify-end gap-2 sm:ml-auto">
                <Button type="button" variant="secondary" onClick={() => clearBanquetEdit()}>
                  Cancel
                </Button>
                <Button type="button" disabled={savingBanquet} onClick={() => void saveBanquetEdit()}>
                  Save Changes
                </Button>
              </div>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <ConfirmationModal
        open={Boolean(tableDeleteConfirmRow)}
        title={tableDeleteTitle}
        description={tableDeleteDescription}
        destructive
        confirmDisabled={tableDeleting}
        onCancel={() => {
          setTableDeleteConfirmRow(null);
          setTableDeleting(false);
        }}
        onConfirm={() => void onConfirmDeleteTable()}
      />

      <ConfirmationModal
        open={banquetDeleteConfirmId != null}
        title="Delete Banquet"
        description="This banquet will be removed from the floor plan. Existing bookings may still need to be handled separately."
        destructive
        confirmDisabled={banquetDeleting}
        onCancel={() => {
          setBanquetDeleteConfirmId(null);
          setBanquetDeleting(false);
        }}
        onConfirm={() => void onConfirmDeleteBanquet()}
      />

      <ConfirmationModal
        open={floorDisableTarget != null}
        title="Disable floor?"
        description={
          floorDisableTarget
            ? `Disable "${floorDisableTarget.name}"? All tables and banquets on this floor will be hidden from Orders, and kitchens on this floor will be deactivated until you enable the floor again.`
            : ""
        }
        destructive
        confirmDisabled={floorActiveToggling}
        onCancel={() => {
          if (!floorActiveToggling) setFloorDisableTarget(null);
        }}
        onConfirm={() => {
          if (floorDisableTarget) void setFloorActive(floorDisableTarget, false);
        }}
      />

      <ConfirmationModal
        open={floorDeleteTarget != null}
        title="Delete floor?"
        description={
          floorDeleteTarget
            ? (() => {
                const counts = countFloorContents(floorDeleteTarget);
                const parts: string[] = [];
                if (counts.sections > 0) parts.push(`${counts.sections} section(s)`);
                if (counts.tables > 0) parts.push(`${counts.tables} table(s)`);
                if (counts.banquets > 0) parts.push(`${counts.banquets} banquet(s)`);
                const onFloor =
                  parts.length > 0
                    ? ` This floor still has ${parts.join(", ")}. Remove them first.`
                    : "";
                return `Permanently delete "${floorDeleteTarget.name}"?${onFloor} The default floor cannot be deleted.`;
              })()
            : ""
        }
        destructive
        confirmDisabled={
          floorDeleting ||
          (floorDeleteTarget != null &&
            (() => {
              const c = countFloorContents(floorDeleteTarget);
              return c.sections > 0 || c.tables > 0 || c.banquets > 0;
            })())
        }
        onCancel={() => {
          if (!floorDeleting) setFloorDeleteTarget(null);
        }}
        onConfirm={() => void deleteFloor()}
      />

      <InfoModal
        open={tableDeleteBlockedOpen}
        title="Cannot delete table"
        message="This table cannot be deleted because it has active orders in progress. Please complete or cancel all active orders on this table before deleting it."
        onClose={() => setTableDeleteBlockedOpen(false)}
      />
    </div>
  );
};
