/** Edge/corner hit zones for banquet resize (local coordinates, px). */
export const BANQUET_EDGE_HIT = 14;
export const BANQUET_CORNER_HIT = 18;

export type BanquetResizeEdge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

export type BanquetGeom = { x: number; y: number; w: number; h: number };

export const banquetResizeCursor = (edge: BanquetResizeEdge): string => {
  switch (edge) {
    case "n":
    case "s":
      return "ns-resize";
    case "e":
    case "w":
      return "ew-resize";
    case "ne":
    case "sw":
      return "nesw-resize";
    case "nw":
    case "se":
      return "nwse-resize";
    default:
      return "";
  }
};

/** Returns which resize edge/corner is under the pointer, or null for body/move. */
export const hitBanquetResizeEdge = (
  localX: number,
  localY: number,
  w: number,
  h: number
): BanquetResizeEdge | null => {
  const nearLeft = localX <= BANQUET_EDGE_HIT;
  const nearRight = localX >= w - BANQUET_EDGE_HIT;
  const nearTop = localY <= BANQUET_EDGE_HIT;
  const nearBottom = localY >= h - BANQUET_EDGE_HIT;

  const nearNw = localX <= BANQUET_CORNER_HIT && localY <= BANQUET_CORNER_HIT;
  const nearNe = localX >= w - BANQUET_CORNER_HIT && localY <= BANQUET_CORNER_HIT;
  const nearSw = localX <= BANQUET_CORNER_HIT && localY >= h - BANQUET_CORNER_HIT;
  const nearSe = localX >= w - BANQUET_CORNER_HIT && localY >= h - BANQUET_CORNER_HIT;

  if (nearNw) return "nw";
  if (nearNe) return "ne";
  if (nearSw) return "sw";
  if (nearSe) return "se";
  if (nearTop) return "n";
  if (nearBottom) return "s";
  if (nearLeft) return "w";
  if (nearRight) return "e";
  return null;
};

export const applyBanquetResizeDelta = (
  edge: BanquetResizeEdge,
  start: BanquetGeom,
  dx: number,
  dy: number,
  minW: number,
  minH: number
): BanquetGeom => {
  let { x, y, w, h } = start;

  if (edge === "e" || edge === "ne" || edge === "se") {
    w = Math.max(minW, start.w + dx);
  }
  if (edge === "w" || edge === "nw" || edge === "sw") {
    const nextW = Math.max(minW, start.w - dx);
    x = start.x + (start.w - nextW);
    w = nextW;
  }
  if (edge === "s" || edge === "se" || edge === "sw") {
    h = Math.max(minH, start.h + dy);
  }
  if (edge === "n" || edge === "ne" || edge === "nw") {
    const nextH = Math.max(minH, start.h - dy);
    y = start.y + (start.h - nextH);
    h = nextH;
  }

  return { x, y, w, h };
};
