export type OrdersCanvasViewport = {
  scale: number;
  x: number;
  y: number;
};

const storageKey = (branchId: string, floorId: number): string =>
  `orders_viewport_${branchId}_${floorId}`;

const isValidViewport = (v: unknown): v is OrdersCanvasViewport => {
  if (!v || typeof v !== "object") {
    return false;
  }
  const o = v as Record<string, unknown>;
  return (
    typeof o.scale === "number" &&
    Number.isFinite(o.scale) &&
    typeof o.x === "number" &&
    Number.isFinite(o.x) &&
    typeof o.y === "number" &&
    Number.isFinite(o.y)
  );
};

export const loadOrdersCanvasViewport = (
  branchId: string | null | undefined,
  floorId: number | null | undefined
): OrdersCanvasViewport | undefined => {
  if (!branchId || floorId == null) {
    return undefined;
  }
  try {
    const raw = localStorage.getItem(storageKey(branchId, floorId));
    if (!raw) {
      return undefined;
    }
    const parsed: unknown = JSON.parse(raw);
    return isValidViewport(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
};

export const saveOrdersCanvasViewport = (
  branchId: string | null | undefined,
  floorId: number | null | undefined,
  viewport: OrdersCanvasViewport
): void => {
  if (!branchId || floorId == null) {
    return;
  }
  try {
    localStorage.setItem(storageKey(branchId, floorId), JSON.stringify(viewport));
  } catch {
    /* fail silently — auto-fit is fallback */
  }
};

export const clearOrdersCanvasViewport = (
  branchId: string | null | undefined,
  floorId: number | null | undefined
): void => {
  if (!branchId || floorId == null) {
    return;
  }
  try {
    localStorage.removeItem(storageKey(branchId, floorId));
  } catch {
    /* fail silently */
  }
};
