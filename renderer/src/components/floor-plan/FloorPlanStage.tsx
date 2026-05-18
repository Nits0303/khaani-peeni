import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Circle, Group, Layer, Line, Rect, Stage, Text } from "react-konva";
import type { KonvaEventObject } from "konva/lib/Node";
import Konva from "konva";
import { computeFitToContent } from "@renderer/lib/compute-fit-to-content";
import type { LayoutBanquet, LayoutFloor, LayoutTable, TableCanvasStatus } from "@renderer/lib/infrastructure-layout-types";
import {
  applyBanquetResizeDelta,
  banquetResizeCursor,
  hitBanquetResizeEdge,
  type BanquetGeom,
  type BanquetResizeEdge,
} from "@renderer/lib/banquet-resize";
import { chairColorForStatus, tableFillForStatus } from "@renderer/lib/infrastructure-layout-types";

const BG = "#F2F0EE";
type BanquetBookingWindow = { start_time: string; end_time: string };
const collectLayoutFitRects = (
  fl: LayoutFloor,
  opts?: { activeOnly?: boolean }
): Array<{ canvas_x: number; canvas_y: number; canvas_width: number; canvas_height: number }> => {
  const out: Array<{ canvas_x: number; canvas_y: number; canvas_width: number; canvas_height: number }> = [];
  for (const s of fl.sections) {
    for (const t of s.tables) {
      if (opts?.activeOnly && !t.is_active) {
        continue;
      }
      out.push({
        canvas_x: t.canvas_x,
        canvas_y: t.canvas_y,
        canvas_width: t.canvas_width,
        canvas_height: t.canvas_height,
      });
    }
    for (const b of s.banquets) {
      if (opts?.activeOnly && b.is_active === false) {
        continue;
      }
      out.push({
        canvas_x: b.canvas_x,
        canvas_y: b.canvas_y,
        canvas_width: b.canvas_width,
        canvas_height: b.canvas_height,
      });
    }
  }
  return out;
};

const MiniChair = ({
  x,
  y,
  w,
  h,
  rot,
  color,
}: {
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
  color: string;
}): JSX.Element => (
  <Group x={x} y={y} rotation={rot}>
    <Rect width={w} height={h} cornerRadius={3} fill={color} stroke="#333" strokeWidth={0.5} />
    <Circle x={w / 2} y={-4} radius={4} fill={color} stroke="#333" strokeWidth={0.5} />
  </Group>
);

const RESERVATION_FILL = "#D9C8E6";
const RESERVATION_CHAIR = "#7C5BA1";
const RESERVATION_LOCK_STROKE = "#7C5BA1";

const MERGE_OUTLINE = "#C8B8E8";
const MERGE_SUBLABEL_COLOR = "#4A3A6A";
/** Sprint 27 — Transfer Mode source-selection outline (stronger violet than the merge outline). */
const TRANSFER_SOURCE_OUTLINE = "#7A60A8";

const TableShape = ({
  t,
  onSelect,
  editable = false,
  bounds,
  onMove,
  reservationLabel,
  reservationLocked = false,
  onReservationHover,
  mergeMode = false,
  mergeSelectable = false,
  mergeSelected = false,
  transferMode = false,
  transferSelectable = false,
  transferSource = false,
}: {
  t: LayoutTable;
  onSelect: (id: number, name: string) => void;
  editable?: boolean;
  bounds?: { x: number; y: number; width: number; height: number };
  onMove?: (id: number, pos: { x: number; y: number }) => void;
  reservationLabel?: string;
  /** When true, paint a stronger lock indicator and show a not-allowed cursor. */
  reservationLocked?: boolean;
  onReservationHover?: (info: { label: string; x: number; y: number } | null) => void;
  /**
   * Sprint 26 — Merge Mode UX. When `mergeMode` is true the canvas is in selection mode:
   * the parent decides if a table is selectable (`mergeSelectable`) and whether it's
   * currently picked (`mergeSelected`). Selected tables get a 3px violet outline and a
   * small checkmark; unselectable tables get the "not-allowed" cursor.
   */
  mergeMode?: boolean;
  mergeSelectable?: boolean;
  mergeSelected?: boolean;
  /**
   * Sprint 27 — Transfer Mode UX. When `transferMode` is true the canvas waits for a
   * source pick (step 1) then a destination pick (step 2). The parent passes
   * `transferSource = true` on the currently selected source so the shape draws a
   * 3px stronger-violet outline + an arrow glyph in the top-right corner. Tables that
   * aren't selectable in the current step show the "not-allowed" cursor.
   */
  transferMode?: boolean;
  transferSelectable?: boolean;
  transferSource?: boolean;
}): JSX.Element => {
  const isReserved = Boolean(reservationLabel);
  const fill = isReserved ? RESERVATION_FILL : tableFillForStatus(t.canvas_status);
  const chairC = isReserved ? RESERVATION_CHAIR : chairColorForStatus(t.canvas_status);
  const isMerged = t.canvas_status === "merged";
  const baseStroke = reservationLocked ? RESERVATION_LOCK_STROKE : "#333";
  const baseStrokeWidth = reservationLocked ? 3 : 1;
  // Transfer-source outline takes precedence over the merge-selection outline because
  // the two modes are mutually exclusive at the parent level — but be defensive.
  const tableStroke = transferSource
    ? TRANSFER_SOURCE_OUTLINE
    : mergeSelected
      ? MERGE_OUTLINE
      : baseStroke;
  const tableStrokeWidth = transferSource || mergeSelected ? 3 : baseStrokeWidth;

  /**
   * In view mode (Orders page) we want a real "this is clickable" cursor over
   * tables, and a "you can't tap this" cursor over reservation-locked tables.
   * Konva doesn't ship a per-shape `cursor:` so we toggle the underlying
   * `<canvas>` style on enter/leave. Edit mode keeps Konva's drag defaults.
   */
  const applyCursor = (e: KonvaEventObject<MouseEvent>, next: string): void => {
    if (editable) return;
    const container = e.target.getStage()?.container();
    if (container) container.style.cursor = next;
  };
  const handleShapeEnter = (e: KonvaEventObject<MouseEvent>): void => {
    const cursor = reservationLocked
      ? "not-allowed"
      : mergeMode && !mergeSelectable
        ? "not-allowed"
        : transferMode && !transferSelectable && !transferSource
          ? "not-allowed"
          : "pointer";
    applyCursor(e, cursor);
    if (reservationLabel && onReservationHover) {
      const p = e.target.getStage()?.getPointerPosition();
      if (p) onReservationHover({ label: reservationLabel, x: p.x, y: p.y });
    }
  };
  const handleShapeMove = (e: KonvaEventObject<MouseEvent>): void => {
    if (!reservationLabel || !onReservationHover) return;
    const p = e.target.getStage()?.getPointerPosition();
    if (p) onReservationHover({ label: reservationLabel, x: p.x, y: p.y });
  };
  const handleShapeLeave = (e: KonvaEventObject<MouseEvent>): void => {
    applyCursor(e, "");
    if (reservationLabel && onReservationHover) onReservationHover(null);
  };
  const groupRef = useRef<Konva.Group>(null);
  const w = t.canvas_width;
  const h = t.canvas_height;
  const seats = Math.min(16, Math.max(1, t.seat_count));
  const label = (t.name ?? "").replace(/^Table\s+/i, "").trim() || t.name;
  const inactiveGhost = editable && !t.is_active;

  useLayoutEffect(() => {
    const node = groupRef.current;
    if (!node) {
      return;
    }
    node.position({ x: t.canvas_x, y: t.canvas_y });
  }, [t.canvas_x, t.canvas_y, editable]);

  const chairs: JSX.Element[] = [];
  const chairRadius = 6;
  const pad = 10;

  const addRing = (cx: number, cy: number, r: number, count: number): void => {
    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2 - Math.PI / 2;
      const px = cx + Math.cos(ang) * r;
      const py = cy + Math.sin(ang) * r;
      chairs.push(<Circle key={`c${i}`} x={px} y={py} radius={chairRadius} fill={chairC} stroke="#335A4D" strokeWidth={1} />);
    }
  };

  if (t.shape === "circle") {
    const r = Math.min(w, h) / 2;
    const cx = w / 2;
    const cy = h / 2;
    addRing(cx, cy, r + pad + chairRadius, seats);
    return (
      <Group
        ref={groupRef}
        x={t.canvas_x}
        y={t.canvas_y}
        opacity={inactiveGhost ? 0.38 : 1}
        draggable={editable && t.is_active}
        dragBoundFunc={(p) => {
          if (!editable || !bounds || !t.is_active) {
            return p;
          }
          const minX = bounds.x;
          const minY = bounds.y;
          const maxX = bounds.x + bounds.width - w;
          const maxY = bounds.y + bounds.height - h;
          return {
            x: Math.min(maxX, Math.max(minX, p.x)),
            y: Math.min(maxY, Math.max(minY, p.y)),
          };
        }}
        onDragEnd={(e) => {
          if (!editable || !t.is_active) {
            return;
          }
          onMove?.(t.id, { x: e.target.x(), y: e.target.y() });
        }}
        onClick={(e: KonvaEventObject<MouseEvent>) => {
          e.cancelBubble = true;
          onSelect(t.id, t.name);
        }}
        onTap={(e: KonvaEventObject<Event>) => {
          e.cancelBubble = true;
          onSelect(t.id, t.name);
        }}
        onMouseEnter={handleShapeEnter}
        onMouseMove={handleShapeMove}
        onMouseLeave={handleShapeLeave}
      >
        {chairs}
        <Circle x={cx} y={cy} radius={r} fill={fill} stroke={tableStroke} strokeWidth={tableStrokeWidth} />
        <Text
          x={12}
          y={isMerged ? h / 2 - 18 : h / 2 - 9}
          width={Math.max(20, w - 24)}
          align="center"
          text={label}
          fontSize={18}
          fontStyle="bold"
          fill="#1a3a2a"
        />
        {isMerged ? (
          <Text
            x={12}
            y={h / 2 + 4}
            width={Math.max(20, w - 24)}
            align="center"
            text="Merged"
            fontSize={11}
            fontStyle="bold"
            fill={MERGE_SUBLABEL_COLOR}
          />
        ) : null}
        {mergeSelected ? (
          <Text
            x={w - 22}
            y={6}
            width={20}
            align="center"
            text="✓"
            fontSize={16}
            fontStyle="bold"
            fill={MERGE_OUTLINE}
          />
        ) : null}
        {transferSource ? (
          <Text
            x={w - 22}
            y={6}
            width={20}
            align="center"
            text="➜"
            fontSize={16}
            fontStyle="bold"
            fill={TRANSFER_SOURCE_OUTLINE}
          />
        ) : null}
      </Group>
    );
  }

  const perSide = Math.min(4, Math.ceil(seats / 4));
    const topN = Math.min(perSide, seats);
    const rightN = Math.min(perSide, Math.max(0, seats - topN));
    const bottomN = Math.min(perSide, Math.max(0, seats - topN - rightN));
    const leftN = Math.max(0, seats - topN - rightN - bottomN);
  let idx = 0;
  for (let i = 0; i < topN; i++) {
    const px = (w / (topN + 1)) * (i + 1);
    chairs.push(<Circle key={`t${idx++}`} x={px} y={-pad} radius={chairRadius} fill={chairC} stroke="#335A4D" strokeWidth={1} />);
  }
  for (let i = 0; i < rightN; i++) {
    const py = (h / (rightN + 1)) * (i + 1);
    chairs.push(<Circle key={`t${idx++}`} x={w + pad} y={py} radius={chairRadius} fill={chairC} stroke="#335A4D" strokeWidth={1} />);
  }
  for (let i = 0; i < bottomN; i++) {
    const px = w - (w / (bottomN + 1)) * (i + 1);
    chairs.push(<Circle key={`t${idx++}`} x={px} y={h + pad} radius={chairRadius} fill={chairC} stroke="#335A4D" strokeWidth={1} />);
  }
  for (let i = 0; i < leftN; i++) {
    const py = h - (h / (leftN + 1)) * (i + 1);
    chairs.push(<Circle key={`t${idx++}`} x={-pad} y={py} radius={chairRadius} fill={chairC} stroke="#335A4D" strokeWidth={1} />);
  }

  return (
    <Group
      ref={groupRef}
      x={t.canvas_x}
      y={t.canvas_y}
      opacity={inactiveGhost ? 0.38 : 1}
      draggable={editable && t.is_active}
      dragBoundFunc={(p) => {
        if (!editable || !bounds || !t.is_active) {
          return p;
        }
        const minX = bounds.x;
        const minY = bounds.y;
        const maxX = bounds.x + bounds.width - w;
        const maxY = bounds.y + bounds.height - h;
        return {
          x: Math.min(maxX, Math.max(minX, p.x)),
          y: Math.min(maxY, Math.max(minY, p.y)),
        };
      }}
      onDragEnd={(e) => {
        if (!editable || !t.is_active) {
          return;
        }
        onMove?.(t.id, { x: e.target.x(), y: e.target.y() });
      }}
      onClick={(e: KonvaEventObject<MouseEvent>) => {
        e.cancelBubble = true;
        onSelect(t.id, t.name);
      }}
      onTap={(e: KonvaEventObject<Event>) => {
        e.cancelBubble = true;
        onSelect(t.id, t.name);
      }}
      onMouseEnter={handleShapeEnter}
      onMouseMove={handleShapeMove}
      onMouseLeave={handleShapeLeave}
    >
      {chairs}
      <Rect x={0} y={0} width={w} height={h} cornerRadius={8} fill={fill} stroke={tableStroke} strokeWidth={tableStrokeWidth} />
      <Text
        x={12}
        y={isMerged ? h / 2 - 24 : h / 2 - 15}
        width={Math.max(20, w - 24)}
        align="center"
        text={label}
        fontSize={30}
        fontStyle="bold"
        fill="#1a3a2a"
      />
      {isMerged ? (
        <Text
          x={12}
          y={h / 2 + 12}
          width={Math.max(20, w - 24)}
          align="center"
          text="Merged"
          fontSize={14}
          fontStyle="bold"
          fill={MERGE_SUBLABEL_COLOR}
        />
      ) : null}
      {mergeSelected ? (
        <Text
          x={w - 28}
          y={8}
          width={24}
          align="center"
          text="✓"
          fontSize={22}
          fontStyle="bold"
          fill={MERGE_OUTLINE}
        />
      ) : null}
      {transferSource ? (
        <Text
          x={w - 28}
          y={8}
          width={24}
          align="center"
          text="➜"
          fontSize={22}
          fontStyle="bold"
          fill={TRANSFER_SOURCE_OUTLINE}
        />
      ) : null}
    </Group>
  );
};

const pointerToBanquetLocal = (group: Konva.Group, stage: Konva.Stage): { x: number; y: number } | null => {
  const pos = stage.getPointerPosition();
  if (!pos) {
    return null;
  }
  const t = group.getAbsoluteTransform().copy();
  t.invert();
  return t.point(pos);
};

const BanquetCard = ({
  b,
  onSelect,
  editable = false,
  onMove,
  onResize,
  onCalendarClick,
}: {
  b: LayoutBanquet;
  onSelect?: (id: number) => void;
  editable?: boolean;
  onMove?: (id: number, pos: { x: number; y: number }) => void;
  onResize?: (id: number, next: { x: number; y: number; width: number; height: number }) => void;
  onCalendarClick?: (id: number) => void;
}): JSX.Element => {
  const fill =
    b.status === "available"
      ? "#4A9A7A"
      : b.status === "booked"
        ? "#9A6A3A"
        : b.status === "active"
          ? "#C03030"
          : "#555555";
  const minW = 240;
  const minH = 160;

  const groupRef = useRef<Konva.Group>(null);
  const geomRef = useRef<BanquetGeom>({ x: b.canvas_x, y: b.canvas_y, w: b.canvas_width, h: b.canvas_height });
  const resizeSessionRef = useRef<{
    edge: BanquetResizeEdge;
    startGeom: BanquetGeom;
    startPointer: { x: number; y: number };
  } | null>(null);
  const skipClickRef = useRef(false);
  const hoverEdgeRef = useRef<BanquetResizeEdge | null>(null);
  const [hovered, setHovered] = useState(false);
  const [resizing, setResizing] = useState(false);
  const [previewGeom, setPreviewGeom] = useState<BanquetGeom | null>(null);

  const geom = previewGeom ?? {
    x: b.canvas_x,
    y: b.canvas_y,
    w: b.canvas_width,
    h: b.canvas_height,
  };
  const banquetActive = b.is_active !== false;
  const inactiveGhost = editable && !banquetActive;

  useEffect(() => {
    geomRef.current = { x: b.canvas_x, y: b.canvas_y, w: b.canvas_width, h: b.canvas_height };
    setPreviewGeom(null);
  }, [b.canvas_x, b.canvas_y, b.canvas_width, b.canvas_height]);

  useLayoutEffect(() => {
    const node = groupRef.current;
    if (!node || previewGeom) {
      return;
    }
    node.position({ x: b.canvas_x, y: b.canvas_y });
  }, [b.canvas_x, b.canvas_y, previewGeom]);

  const setStageCursor = (stage: Konva.Stage | null | undefined, cursor: string): void => {
    const container = stage?.container();
    if (container) {
      container.style.cursor = cursor;
    }
  };

  const commitResize = useCallback((): void => {
    const g = geomRef.current;
    onResize?.(b.id, { x: g.x, y: g.y, width: g.w, height: g.h });
    resizeSessionRef.current = null;
    setPreviewGeom(null);
    setResizing(false);
    skipClickRef.current = true;
  }, [b.id, onResize]);

  useEffect(() => {
    if (!resizing) {
      return;
    }
    const stage = groupRef.current?.getStage();
    const group = groupRef.current;
    if (!stage || !group) {
      return;
    }

    const onMove = (): void => {
      const session = resizeSessionRef.current;
      if (!session) {
        return;
      }
      const local = pointerToBanquetLocal(group, stage);
      if (!local) {
        return;
      }
      const dx = local.x - session.startPointer.x;
      const dy = local.y - session.startPointer.y;
      const next = applyBanquetResizeDelta(session.edge, session.startGeom, dx, dy, minW, minH);
      geomRef.current = next;
      setPreviewGeom(next);
    };

    const onUp = (): void => {
      if (resizeSessionRef.current) {
        commitResize();
      }
      setStageCursor(stage, "");
    };

    stage.on("mousemove", onMove);
    stage.on("mouseup", onUp);
    stage.on("mouseleave", onUp);
    return () => {
      stage.off("mousemove", onMove);
      stage.off("mouseup", onUp);
      stage.off("mouseleave", onUp);
    };
  }, [resizing, commitResize, minW, minH]);

  const updateHoverEdge = (e: KonvaEventObject<MouseEvent>): void => {
    if (!editable) {
      return;
    }
    const group = groupRef.current;
    const stage = e.target.getStage();
    if (!group || !stage) {
      return;
    }
    const local = pointerToBanquetLocal(group, stage);
    if (!local) {
      return;
    }
    const g = geomRef.current;
    const edge = hitBanquetResizeEdge(local.x, local.y, g.w, g.h);
    hoverEdgeRef.current = edge;
    if (resizing) {
      return;
    }
    if (edge) {
      setStageCursor(stage, banquetResizeCursor(edge));
    } else {
      setStageCursor(stage, editable ? "move" : "");
    }
  };

  const w = geom.w;
  const h = geom.h;
  const showEditChrome = editable && banquetActive && (hovered || resizing);

  const beginResizeDrag = (e: KonvaEventObject<MouseEvent>): void => {
    const group = groupRef.current;
    const stage = e.target.getStage();
    if (!group || !stage) {
      return;
    }
    const local = pointerToBanquetLocal(group, stage);
    if (!local) {
      return;
    }
    const g = geomRef.current;
    const edge = hitBanquetResizeEdge(local.x, local.y, g.w, g.h);
    if (!edge) {
      return;
    }
    e.cancelBubble = true;
    resizeSessionRef.current = {
      edge,
      startGeom: { ...g },
      startPointer: local,
    };
    setResizing(true);
    setStageCursor(stage, banquetResizeCursor(edge));
  };

  return (
    <Group
      ref={groupRef}
      x={geom.x}
      y={geom.y}
      opacity={inactiveGhost ? 0.38 : 1}
      draggable={editable && banquetActive && !resizing}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => {
        setHovered(false);
        hoverEdgeRef.current = null;
        if (!resizing) {
          setStageCursor(groupRef.current?.getStage(), "");
        }
      }}
      onDragStart={(e) => {
        if (hoverEdgeRef.current) {
          e.cancelBubble = true;
          e.currentTarget.stopDrag();
        }
      }}
      onDragEnd={(e) => {
        if (!editable || !banquetActive) {
          return;
        }
        const nx = e.target.x();
        const ny = e.target.y();
        geomRef.current = { ...geomRef.current, x: nx, y: ny };
        setPreviewGeom(null);
        onMove?.(b.id, { x: nx, y: ny });
      }}
      onClick={(e: KonvaEventObject<MouseEvent>) => {
        if (skipClickRef.current) {
          skipClickRef.current = false;
          return;
        }
        if (resizeSessionRef.current) {
          return;
        }
        e.cancelBubble = true;
        onSelect?.(b.id);
      }}
    >
      <Rect
        x={0}
        y={0}
        width={w}
        height={h}
        cornerRadius={10}
        fill={fill}
        stroke="#222"
        strokeWidth={1}
        onMouseMove={editable && banquetActive ? updateHoverEdge : undefined}
        onMouseDown={editable && banquetActive ? beginResizeDrag : undefined}
      />
      <Text
        x={16}
        y={h / 2 - 20}
        width={Math.max(40, w - 32)}
        align="center"
        text={b.name}
        fontSize={30}
        fontStyle="bold"
        fill="#111111"
        listening={!editable}
      />
      <Text
        x={16}
        y={h / 2 + 10}
        width={Math.max(40, w - 32)}
        align="center"
        text={`Cap. ${b.capacity}`}
        fontSize={18}
        fill="rgba(2, 9, 5, 0.75)"
        listening={!editable}
      />
      <Group
        x={w - 28}
        y={8}
        listening={!editable}
        onClick={(e: KonvaEventObject<MouseEvent>) => {
          e.cancelBubble = true;
          if (!editable) {
            onCalendarClick?.(b.id);
          }
        }}
      >
        <Rect width={20} height={20} cornerRadius={3} fill="rgba(255,255,255,0.15)" stroke="rgba(255,255,255,0.7)" strokeWidth={1} />
        <Text x={5} y={4} text="📅" fontSize={10} listening={false} />
      </Group>
      {showEditChrome ? (
        <Rect
          x={0}
          y={0}
          width={w}
          height={h}
          cornerRadius={10}
          stroke="#d24343cf"
          strokeWidth={2}
          listening={false}
        />
      ) : null}
    </Group>
  );
};

export type FloorPlanViewport = {
  scale: number;
  x: number;
  y: number;
};

export type FloorPlanStageHandle = {
  getViewport: () => { zoom: number; panX: number; panY: number };
  /** Map viewport client coordinates to layout world space (for palette drag-and-drop). */
  clientToWorld: (clientX: number, clientY: number) => { x: number; y: number } | null;
};

export type FloorPlanStageProps = {
  floor: LayoutFloor | null;
  onTableClick: (tableId: number, tableName: string) => void;
  onBanquetClick?: (banquetId: number) => void;
  editMode?: boolean;
  createMode?: "none" | "section" | "table" | "banquet";
  onCanvasClick?: (point: { x: number; y: number }) => void;
  onSectionDrawn?: (rect: { x: number; y: number; width: number; height: number }) => void;
  selectedBanquetId?: number | null;
  onBanquetMove?: (id: number, pos: { x: number; y: number }) => void;
  onBanquetResize?: (id: number, next: { x: number; y: number; width: number; height: number }) => void;
  onBanquetCalendarClick?: (id: number) => void;
  onSectionDrawError?: (message: string) => void;
  onTableMove?: (id: number, pos: { x: number; y: number }) => void;
  loadBanquetBookings?: (banquetId: number) => Promise<BanquetBookingWindow[]>;
  onBackgroundClick?: () => void;
  onDeleteSectionClick?: (sectionId: number) => void;
  /** Map of tableId -> tooltip label for tables that are reserved soon. */
  reservedTableMap?: Map<number, string>;
  /**
   * Tables that are currently inside the "reservation lock" window. The canvas
   * paints these with a stronger ring and a `not-allowed` cursor; click
   * handling itself is the caller's responsibility (the click still fires).
   */
  lockedReservedTableIds?: Set<number>;
  /**
   * Sprint 26 — Merge Mode. When `mergeMode` is true, table clicks call
   * `onTableClick` as usual but the parent should treat the call as a "toggle
   * selection" instead of "open order panel". The canvas paints a violet
   * outline + checkmark on tables whose ids are in `mergeSelectedIds` and
   * shows a `not-allowed` cursor on tables whose ids are *not* in
   * `mergeSelectableIds` (when that set is provided).
   */
  mergeMode?: boolean;
  mergeSelectableIds?: Set<number>;
  mergeSelectedIds?: Set<number>;
  /**
   * Sprint 27 — Transfer Mode. When `transferMode` is true, table clicks still
   * call `onTableClick` but the parent treats them as "pick source" (step 1) or
   * "pick destination" (step 2). The canvas paints a 3px stronger-violet outline
   * + arrow glyph on `transferSourceId` and shows the `not-allowed` cursor on
   * tables whose ids are *not* in `transferSelectableIds` (and aren't the source).
   */
  transferMode?: boolean;
  transferSourceId?: number | null;
  transferSelectableIds?: Set<number>;
  /** When true, ignore `saved_zoom` / pan on the floor object (Orders uses its own viewport). */
  disableSavedViewport?: boolean;
  /** Orders: restore a user-saved viewport from localStorage instead of auto-fit. */
  initialViewport?: FloorPlanViewport;
  /** Fired after user-initiated pan/zoom settles — not during programmatic viewport changes. */
  onViewportChange?: (viewport: FloorPlanViewport) => void;
  /** Fired when the user clicks Reset view (e.g. clear Orders localStorage). */
  onResetView?: () => void;
};

export const FloorPlanStage = forwardRef<FloorPlanStageHandle, FloorPlanStageProps>(function FloorPlanStage(
  {
    floor,
    onTableClick,
    onBanquetClick,
    editMode = false,
    createMode = "none",
    onCanvasClick,
    onSectionDrawn,
    selectedBanquetId,
    onBanquetMove,
    onBanquetResize,
    onBanquetCalendarClick,
    onSectionDrawError,
    onTableMove,
    loadBanquetBookings,
    onBackgroundClick,
    onDeleteSectionClick,
    reservedTableMap,
    lockedReservedTableIds,
    mergeMode = false,
    mergeSelectableIds,
    mergeSelectedIds,
    transferMode = false,
    transferSourceId = null,
    transferSelectableIds,
    disableSavedViewport = false,
    initialViewport,
    onViewportChange,
    onResetView,
  },
  ref
) {
  const [reservationTooltip, setReservationTooltip] = useState<{
    label: string;
    x: number;
    y: number;
  } | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<Konva.Stage | null>(null);
  const sectionsLayerRef = useRef<Konva.Layer | null>(null);
  const panPointerRef = useRef<{ x: number; y: number } | null>(null);
  const isDrawingSectionRef = useRef(false);
  const drawStartRef = useRef<{ x: number; y: number } | null>(null);
  const previewRectRef = useRef<Konva.Rect | null>(null);
  const [size, setSize] = useState({ w: 800, h: 500 });
  const [scale, setScale] = useState(1);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const [calendarBanquetId, setCalendarBanquetId] = useState<number | null>(null);
  const [calendarLoading, setCalendarLoading] = useState(false);
  const [bookedDates, setBookedDates] = useState<Set<string>>(new Set());
  const [calendarMonth, setCalendarMonth] = useState(() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });

  const viewportTweenRef = useRef<Konva.Tween | null>(null);
  const suppressViewportNotifyRef = useRef(false);
  const viewportFloorAppliedRef = useRef<number | null>(null);
  const wheelNotifyTimerRef = useRef<number | null>(null);
  const floorRef = useRef(floor);
  floorRef.current = floor;
  const scaleRef = useRef(scale);
  const posRef = useRef(pos);
  scaleRef.current = scale;
  posRef.current = pos;

  const notifyViewportChange = useCallback((): void => {
    if (suppressViewportNotifyRef.current || !onViewportChange) {
      return;
    }
    onViewportChange({
      scale: scaleRef.current,
      x: posRef.current.x,
      y: posRef.current.y,
    });
  }, [onViewportChange]);

  const applyViewportInstant = useCallback((viewport: FloorPlanViewport): void => {
    suppressViewportNotifyRef.current = true;
    setScale(viewport.scale);
    setPos({ x: viewport.x, y: viewport.y });
    requestAnimationFrame(() => {
      suppressViewportNotifyRef.current = false;
    });
  }, []);

  const destroyViewportTween = useCallback((): void => {
    const tween = viewportTweenRef.current;
    viewportTweenRef.current = null;
    if (!tween) {
      return;
    }
    try {
      tween.destroy();
    } catch {
      // Konva may already have torn down the tween when the stage unmounts.
    }
  }, []);

  const runFitTween = useCallback(
    (fit: { scale: number; x: number; y: number }): void => {
      const st = stageRef.current;
      if (!st) {
        return;
      }
      destroyViewportTween();
      suppressViewportNotifyRef.current = true;
      const stNode = st;
      const tween = new Konva.Tween({
        node: stNode,
        duration: 0.35,
        easing: Konva.Easings.EaseInOut,
        scaleX: fit.scale,
        scaleY: fit.scale,
        x: fit.x,
        y: fit.y,
        onUpdate: () => {
          setScale(stNode.scaleX());
          setPos({ x: stNode.x(), y: stNode.y() });
        },
        onFinish: () => {
          setScale(stNode.scaleX());
          setPos({ x: stNode.x(), y: stNode.y() });
          viewportTweenRef.current = null;
          suppressViewportNotifyRef.current = false;
        },
      });
      viewportTweenRef.current = tween;
      tween.play();
    },
    [destroyViewportTween]
  );

  useImperativeHandle(ref, () => ({
    getViewport: (): { zoom: number; panX: number; panY: number } => ({
      zoom: scaleRef.current,
      panX: posRef.current.x,
      panY: posRef.current.y,
    }),
    clientToWorld: (clientX: number, clientY: number): { x: number; y: number } | null => {
      const wrap = wrapRef.current;
      if (!wrap) {
        return null;
      }
      const rect = wrap.getBoundingClientRect();
      return {
        x: (clientX - rect.left - posRef.current.x) / scaleRef.current,
        y: (clientY - rect.top - posRef.current.y) / scaleRef.current,
      };
    },
  }));

  useEffect(() => {
    if (floor?.id == null) {
      return undefined;
    }
    setCalendarBanquetId(null);
    let cancelled = false;
    let attempt = 0;

    const tryApply = (): void => {
      if (cancelled) {
        return;
      }
      const st = stageRef.current;
      if (!st) {
        attempt += 1;
        if (attempt < 3) {
          window.setTimeout(tryApply, 100);
        } else {
          console.warn("[Canvas] Could not determine stage dimensions for fit-to-content.");
          setScale(1);
          setPos({ x: 0, y: 0 });
        }
        return;
      }
      const vw = st.width();
      const vh = st.height();
      if (vw <= 0 || vh <= 0) {
        attempt += 1;
        if (attempt < 3) {
          window.setTimeout(tryApply, 100);
        } else {
          console.warn("[Canvas] Could not determine stage dimensions for fit-to-content.");
          setScale(1);
          setPos({ x: 0, y: 0 });
        }
        return;
      }

      destroyViewportTween();

      const currentFloor = floorRef.current;
      if (!currentFloor || currentFloor.id !== floor.id || cancelled) {
        return;
      }

      const isFloorViewportChange = viewportFloorAppliedRef.current !== floor.id;

      const sz = currentFloor.saved_zoom;
      const sx = currentFloor.saved_pan_x;
      const sy = currentFloor.saved_pan_y;
      const hasSaved =
        !disableSavedViewport &&
        !editMode &&
        typeof sz === "number" &&
        Number.isFinite(sz) &&
        typeof sx === "number" &&
        Number.isFinite(sx) &&
        typeof sy === "number" &&
        Number.isFinite(sy);

      if (hasSaved) {
        applyViewportInstant({ scale: sz, x: sx, y: sy });
        viewportFloorAppliedRef.current = floor.id;
        return;
      }

      if (disableSavedViewport && initialViewport && isFloorViewportChange) {
        applyViewportInstant(initialViewport);
        viewportFloorAppliedRef.current = floor.id;
        return;
      }

      if (disableSavedViewport && initialViewport && !isFloorViewportChange) {
        return;
      }

      const objects = collectLayoutFitRects(currentFloor, { activeOnly: editMode });
      const fit = computeFitToContent(objects, vw, vh, 60);
      runFitTween(fit);
      viewportFloorAppliedRef.current = floor.id;
    };

    const raf = requestAnimationFrame(() => {
      tryApply();
    });

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      destroyViewportTween();
      if (wheelNotifyTimerRef.current != null) {
        window.clearTimeout(wheelNotifyTimerRef.current);
        wheelNotifyTimerRef.current = null;
      }
    };
  }, [
    floor?.id,
    editMode,
    disableSavedViewport,
    initialViewport?.scale,
    initialViewport?.x,
    initialViewport?.y,
    size.w,
    size.h,
    destroyViewportTween,
    runFitTween,
    applyViewportInstant,
  ]);

  const measure = useCallback(() => {
    const el = wrapRef.current;
    if (!el) {
      return;
    }
    const r = el.getBoundingClientRect();
    const next = { w: Math.max(320, r.width), h: Math.max(280, r.height) };
    setSize((prev) => {
      if (Math.abs(prev.w - next.w) < 1 && Math.abs(prev.h - next.h) < 1) {
        return prev;
      }
      return next;
    });
  }, []);

  useEffect(() => {
    measure();
    const ro = new ResizeObserver(() => measure());
    if (wrapRef.current) {
      ro.observe(wrapRef.current);
    }
    return () => ro.disconnect();
  }, [measure]);

  const contentSize = useMemo(() => {
    if (!floor) {
      return { w: 1200, h: 800 };
    }
    let maxX = 1000;
    let maxY = 800;
    for (const s of floor.sections) {
      maxX = Math.max(maxX, s.canvas_x + s.canvas_width + 80);
      maxY = Math.max(maxY, s.canvas_y + s.canvas_height + 80);
      for (const t of s.tables) {
        maxX = Math.max(maxX, t.canvas_x + t.canvas_width + 80);
        maxY = Math.max(maxY, t.canvas_y + t.canvas_height + 80);
      }
      for (const b of s.banquets) {
        maxX = Math.max(maxX, b.canvas_x + b.canvas_width + 40);
        maxY = Math.max(maxY, b.canvas_y + b.canvas_height + 40);
      }
    }
    return { w: Math.max(8000, maxX), h: Math.max(6000, maxY) };
  }, [floor]);

  const isPanStartTarget = (target: { getClassName: () => string; name: () => string }): boolean => {
    const cls = target.getClassName();
    return cls === "Stage" || target.name() === "floor-bg";
  };

  const pointerWorld = (e: KonvaEventObject<MouseEvent | TouchEvent>): { x: number; y: number } | null => {
    const stage = e.target.getStage();
    const p = stage?.getPointerPosition();
    if (!p) {
      return null;
    }
    return { x: (p.x - pos.x) / scale, y: (p.y - pos.y) / scale };
  };

  const beginPan = (e: KonvaEventObject<MouseEvent | TouchEvent>): void => {
    if ("button" in e.evt && e.evt.button !== 0) {
      return;
    }
    if (!isPanStartTarget(e.target)) {
      return;
    }
    if (editMode && createMode === "section") {
      return;
    }
    if (editMode && (createMode === "table" || createMode === "banquet")) {
      return;
    }
    const stage = e.target.getStage();
    const p = stage?.getPointerPosition();
    if (!p) {
      return;
    }
    panPointerRef.current = { x: p.x, y: p.y };
    setIsPanning(true);
  };

  const movePan = (e: KonvaEventObject<MouseEvent | TouchEvent>): void => {
    if (editMode && createMode === "section") {
      return;
    }
    if (!isPanning || !panPointerRef.current) {
      return;
    }
    const stage = e.target.getStage();
    const p = stage?.getPointerPosition();
    if (!p) {
      return;
    }
    const dx = p.x - panPointerRef.current.x;
    const dy = p.y - panPointerRef.current.y;
    if (dx !== 0 || dy !== 0) {
      setPos((prev) => ({ x: Math.min(0, prev.x + dx), y: Math.min(0, prev.y + dy) }));
    }
    panPointerRef.current = { x: p.x, y: p.y };
  };

  const endPan = (): void => {
    const wasPanning = isPanning;
    panPointerRef.current = null;
    setIsPanning(false);
    if (wasPanning) {
      notifyViewportChange();
    }
  };

  useEffect(() => {
    const stage = stageRef.current;
    const layer = sectionsLayerRef.current;
    if (!stage || !layer || !editMode || createMode !== "section") {
      return;
    }

    const toWorld = (p: { x: number; y: number }): { x: number; y: number } => ({
      x: (p.x - stage.x()) / stage.scaleX(),
      y: (p.y - stage.y()) / stage.scaleY(),
    });

    const onDown = (): void => {
      const p = stage.getPointerPosition();
      if (!p) {
        return;
      }
      const wp = toWorld(p);
      drawStartRef.current = wp;
      isDrawingSectionRef.current = true;
      try {
        previewRectRef.current?.destroy();
      } catch {
        /* preview already destroyed */
      }
      const preview = new Konva.Rect({
        x: wp.x,
        y: wp.y,
        width: 0,
        height: 0,
        fill: "rgba(126,200,227,0.2)",
        stroke: "#7EC8E3",
        strokeWidth: 1.5,
        dash: [6, 3],
        listening: false,
      });
      layer.add(preview);
      layer.batchDraw();
      previewRectRef.current = preview;
    };

    const onMove = (): void => {
      if (!isDrawingSectionRef.current || !drawStartRef.current || !previewRectRef.current) {
        return;
      }
      const p = stage.getPointerPosition();
      if (!p) {
        return;
      }
      const wp = toWorld(p);
      const start = drawStartRef.current;
      const x = Math.min(start.x, wp.x);
      const y = Math.min(start.y, wp.y);
      const width = Math.abs(wp.x - start.x);
      const height = Math.abs(wp.y - start.y);
      previewRectRef.current.position({ x, y });
      previewRectRef.current.size({ width, height });
      layer.batchDraw();
    };

    const onUp = (): void => {
      if (!isDrawingSectionRef.current || !previewRectRef.current) {
        return;
      }
      isDrawingSectionRef.current = false;
      drawStartRef.current = null;
      const rect = previewRectRef.current;
      const payload = { x: rect.x(), y: rect.y(), width: rect.width(), height: rect.height() };
      rect.destroy();
      previewRectRef.current = null;
      layer.batchDraw();
      if (payload.width < 200 || payload.height < 200) {
        onSectionDrawError?.("Section too small. Minimum size is 200x200.");
        return;
      }
      onSectionDrawn?.(payload);
    };

    stage.on("mousedown.sectionDraw touchstart.sectionDraw", onDown);
    stage.on("mousemove.sectionDraw touchmove.sectionDraw", onMove);
    stage.on("mouseup.sectionDraw touchend.sectionDraw", onUp);
    return () => {
      stage.off(".sectionDraw");
      isDrawingSectionRef.current = false;
      drawStartRef.current = null;
      try {
        previewRectRef.current?.destroy();
      } catch {
        /* preview already destroyed */
      }
      previewRectRef.current = null;
      layer.batchDraw();
    };
  }, [createMode, editMode, onSectionDrawError, onSectionDrawn]);

  const gridLines = useMemo(() => {
    const spacing = 120;
    const lines: JSX.Element[] = [];
    for (let x = 0; x <= contentSize.w; x += spacing) {
      lines.push(<Line key={`gx-${x}`} points={[x, 0, x, contentSize.h]} stroke="rgba(0,0,0,0.05)" strokeWidth={1} listening={false} />);
    }
    for (let y = 0; y <= contentSize.h; y += spacing) {
      lines.push(<Line key={`gy-${y}`} points={[0, y, contentSize.w, y]} stroke="rgba(0,0,0,0.05)" strokeWidth={1} listening={false} />);
    }
    return lines;
  }, [contentSize.h, contentSize.w]);

  useEffect(() => {
    if (calendarBanquetId == null || !loadBanquetBookings) {
      return;
    }
    setCalendarLoading(true);
    void loadBanquetBookings(calendarBanquetId)
      .then((rows) => {
        const dates = new Set<string>();
        for (const b of rows) {
          const s = new Date(b.start_time);
          const e = new Date(b.end_time);
          if (!Number.isFinite(s.getTime()) || !Number.isFinite(e.getTime())) {
            continue;
          }
          const cur = new Date(s.getFullYear(), s.getMonth(), s.getDate());
          const end = new Date(e.getFullYear(), e.getMonth(), e.getDate());
          while (cur <= end) {
            dates.add(cur.toISOString().slice(0, 10));
            cur.setDate(cur.getDate() + 1);
          }
        }
        setBookedDates(dates);
      })
      .finally(() => setCalendarLoading(false));
  }, [calendarBanquetId, loadBanquetBookings]);

  if (!floor) {
    return (
      <div ref={wrapRef} className="flex min-h-[320px] flex-1 items-center justify-center rounded-lg border border-dashed border-bg-modal text-fg-muted">
        No floor data
      </div>
    );
  }

  /**
   * Wrapper cursor rules:
   *   - Infrastructure / edit mode → keep the existing grab / grabbing /
   *     crosshair affordances since panning + section-draw are common.
   *   - Orders / view mode → plain default cursor at rest. The grabbing cursor
   *     still appears while the user is actively panning (helpful feedback)
   *     but never `grab` at rest. Pointer / not-allowed over individual tables
   *     is handled by `TableShape`'s mouse handlers.
   */
  const wrapperCursorClass = editMode
    ? createMode === "section"
      ? "cursor-crosshair"
      : isPanning
        ? "cursor-grabbing"
        : "cursor-grab"
    : isPanning
      ? "cursor-grabbing"
      : "cursor-default";

  return (
    <div
      ref={wrapRef}
      className={`relative min-h-0 flex-1 overflow-hidden border border-bg-modal ${wrapperCursorClass}`}
    >
      <Stage
        ref={(node) => {
          stageRef.current = node;
        }}
        width={size.w}
        height={size.h}
        scaleX={scale}
        scaleY={scale}
        x={pos.x}
        y={pos.y}
        style={{ display: "block", margin: 0, padding: 0 }}
        onMouseDown={beginPan}
        onMouseMove={movePan}
        onMouseUp={endPan}
        onMouseLeave={endPan}
        onTouchStart={beginPan}
        onTouchMove={movePan}
        onTouchEnd={endPan}
        onClick={(e) => {
          if (!editMode || !isPanStartTarget(e.target)) {
            return;
          }
          onBackgroundClick?.();
          if (createMode === "table" || createMode === "banquet") {
            const wp = pointerWorld(e);
            if (wp) {
              onCanvasClick?.(wp);
            }
          }
        }}
        onWheel={(e) => {
          e.evt.preventDefault();
          const stage = e.target.getStage();
          if (!stage) {
            return;
          }
          const oldScale = scale;
          const pointer = stage.getPointerPosition();
          if (!pointer) {
            return;
          }
          const direction = e.evt.deltaY > 0 ? -1 : 1;
          const newScale = direction > 0 ? oldScale * 1.08 : oldScale / 1.08;
          const clamped = Math.min(1.5, Math.max(0.2, newScale));
          setScale(clamped);
          setPos((prev) => ({ x: Math.min(0, prev.x), y: Math.min(0, prev.y) }));
          if (wheelNotifyTimerRef.current != null) {
            window.clearTimeout(wheelNotifyTimerRef.current);
          }
          wheelNotifyTimerRef.current = window.setTimeout(() => {
            wheelNotifyTimerRef.current = null;
            notifyViewportChange();
          }, 150);
        }}
      >
        <Layer
          ref={(node) => {
            sectionsLayerRef.current = node;
          }}
        >
          <Rect x={0} y={0} width={contentSize.w} height={contentSize.h} fill={BG} name="floor-bg" />
          {gridLines}
          {floor.sections.map((s) => (
            <Group key={`sec-highlight-${s.id}`}>
              <Rect
                x={s.canvas_x}
                y={s.canvas_y}
                width={s.canvas_width}
                height={s.canvas_height}
                fill="rgba(126,200,227,0.12)"
                cornerRadius={6}
                listening={false}
              />
              <Text
                x={s.canvas_x + 8}
                y={s.canvas_y + 6}
                text={s.name}
                fontSize={10}
                fill="rgba(0,0,0,0.35)"
                listening={false}
              />
              {editMode ? (
                <Group
                  x={s.canvas_x + s.canvas_width - 16}
                  y={s.canvas_y + 4}
                  onClick={(e: KonvaEventObject<MouseEvent>) => {
                    e.cancelBubble = true;
                    onDeleteSectionClick?.(s.id);
                  }}
                >
                  <Rect width={12} height={12} cornerRadius={3} fill="rgba(255,255,255,0.75)" stroke="rgba(0,0,0,0.2)" strokeWidth={1} />
                  <Text x={3} y={0} text="×" fontSize={11} fill="#C03030" />
                </Group>
              ) : null}
            </Group>
          ))}
          {floor.sections.flatMap((s) => [
            ...s.banquets.map((b) => (
              <BanquetCard
                key={`b${b.id}`}
                b={b}
                onSelect={onBanquetClick}
                editable={editMode}
                onMove={onBanquetMove}
                onResize={onBanquetResize}
                onCalendarClick={(id) => {
                  onBanquetCalendarClick?.(id);
                  setCalendarBanquetId(id);
                }}
              />
            )),
            ...s.tables.map((t) => (
              <TableShape
                key={`t${t.id}`}
                t={t}
                onSelect={onTableClick}
                editable={editMode}
                bounds={{ x: 0, y: 0, width: contentSize.w, height: contentSize.h }}
                onMove={onTableMove}
                reservationLabel={reservedTableMap?.get(t.id)}
                reservationLocked={lockedReservedTableIds?.has(t.id) ?? false}
                onReservationHover={setReservationTooltip}
                mergeMode={mergeMode}
                mergeSelectable={mergeMode ? mergeSelectableIds?.has(t.id) ?? false : false}
                mergeSelected={mergeMode ? mergeSelectedIds?.has(t.id) ?? false : false}
                transferMode={transferMode}
                transferSelectable={transferMode ? transferSelectableIds?.has(t.id) ?? false : false}
                transferSource={transferMode ? transferSourceId === t.id : false}
              />
            )),
          ])}
        </Layer>
      </Stage>
      {calendarBanquetId != null ? (
        <div className="absolute right-4 top-4 z-20 w-72 rounded-lg border border-white/10 bg-bg-modal p-3 shadow-2xl">
          <div className="mb-2 flex items-center justify-between">
            <button type="button" className="text-fg-muted" onClick={() => setCalendarMonth((m) => new Date(m.getFullYear(), m.getMonth() - 1, 1))}>
              {"<"}
            </button>
            <div className="text-sm font-medium text-fg-white">
              {calendarMonth.toLocaleString(undefined, { month: "long", year: "numeric" })}
            </div>
            <button type="button" className="text-fg-muted" onClick={() => setCalendarMonth((m) => new Date(m.getFullYear(), m.getMonth() + 1, 1))}>
              {">"}
            </button>
          </div>
          {calendarLoading ? (
            <div className="py-8 text-center text-sm text-fg-muted">Loading...</div>
          ) : (
            <div className="grid grid-cols-7 gap-1 text-center text-xs">
              {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map((d) => (
                <div key={d} className="py-1 text-fg-muted">{d}</div>
              ))}
              {Array.from({ length: new Date(calendarMonth.getFullYear(), calendarMonth.getMonth(), 1).getDay() }).map((_, i) => (
                <div key={`e-${i}`} />
              ))}
              {Array.from({ length: new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + 1, 0).getDate() }).map((_, i) => {
                const d = i + 1;
                const ymd = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth(), d).toISOString().slice(0, 10);
                const isBooked = bookedDates.has(ymd);
                return (
                  <div key={d} className={`rounded py-1 ${isBooked ? "bg-blue-500 text-white" : "text-fg-white"}`}>
                    {d}
                  </div>
                );
              })}
            </div>
          )}
          <button type="button" className="mt-2 text-xs text-fg-muted underline" onClick={() => setCalendarBanquetId(null)}>
            Close
          </button>
        </div>
      ) : null}
      {reservationTooltip ? (
        <div
          className="pointer-events-none absolute z-30 rounded-md border border-bg-modal bg-bg-modal/95 px-2 py-1 text-xs text-fg-white shadow-md"
          style={{
            left: Math.min(Math.max(0, reservationTooltip.x + 12), size.w - 220),
            top: Math.min(Math.max(0, reservationTooltip.y + 12), size.h - 60),
          }}
        >
          {reservationTooltip.label}
        </div>
      ) : null}
      <div className="pointer-events-none absolute bottom-3 right-3 flex items-center gap-2 rounded-md bg-bg-modal/90 px-2 py-1 text-xs text-fg-white">
        <span>{Math.round(scale * 100)}%</span>
      </div>
      <div className="absolute bottom-3 right-24 flex gap-1">
        <button
          type="button"
          className="rounded bg-bg-modal/90 px-2 py-1 text-sm text-fg-white hover:bg-bg-modal"
          onClick={() => {
            setScale((s) => Math.min(1.5, s * 1.15));
            setPos({ x: 0, y: 0 });
            notifyViewportChange();
          }}
        >
          +
        </button>
        <button
          type="button"
          className="rounded bg-bg-modal/90 px-2 py-1 text-sm text-fg-white hover:bg-bg-modal"
          onClick={() => {
            setScale((s) => Math.max(0.2, s / 1.15));
            setPos({ x: 0, y: 0 });
            notifyViewportChange();
          }}
        >
          −
        </button>
        <button
          type="button"
          className="rounded bg-bg-modal/90 px-2 py-1 text-xs text-fg-white hover:bg-bg-modal"
          onClick={() => {
            if (!floor) {
              return;
            }
            const st = stageRef.current;
            if (!st) {
              return;
            }
            const vw = st.width();
            const vh = st.height();
            if (vw <= 0 || vh <= 0) {
              return;
            }
            onResetView?.();
            viewportFloorAppliedRef.current = floor.id;
            const objects = collectLayoutFitRects(floor, { activeOnly: editMode });
            const fit = computeFitToContent(objects, vw, vh, 60);
            runFitTween(fit);
          }}
        >
          Reset view
        </button>
      </div>
    </div>
  );
});

FloorPlanStage.displayName = "FloorPlanStage";
