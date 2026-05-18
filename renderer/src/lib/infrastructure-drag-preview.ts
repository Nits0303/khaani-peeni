/** Layout defaults from server `resolveTableDimensions` / banquet create. */
export const DEFAULT_TABLE_LAYOUT = { width: 120, height: 120, seats: 4 } as const;
export const DEFAULT_BANQUET_LAYOUT = { width: 280, height: 200 } as const;

const TABLE_FILL = "#B2DFCF";
const TABLE_CHAIR = "#5A9A7A";
const TABLE_STROKE = "#333333";

const BANQUET_FILL = "#4A9A7A";
const BANQUET_STROKE = "#222222";

const drawSquareTablePreview = (
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  seats: number,
  offsetX: number,
  offsetY: number
): void => {
  const chairRadius = 6;
  const pad = 10;
  const perSide = Math.min(4, Math.ceil(seats / 4));
  const topN = Math.min(perSide, seats);
  const rightN = Math.min(perSide, Math.max(0, seats - topN));
  const bottomN = Math.min(perSide, Math.max(0, seats - topN - rightN));
  const leftN = Math.max(0, seats - topN - rightN - bottomN);

  const drawChair = (cx: number, cy: number): void => {
    ctx.beginPath();
    ctx.arc(offsetX + cx, offsetY + cy, chairRadius, 0, Math.PI * 2);
    ctx.fillStyle = TABLE_CHAIR;
    ctx.fill();
    ctx.strokeStyle = "#335A4D";
    ctx.lineWidth = 1;
    ctx.stroke();
  };

  let idx = 0;
  for (let i = 0; i < topN; i++) {
    const px = (w / (topN + 1)) * (i + 1);
    drawChair(px, -pad);
    idx++;
  }
  for (let i = 0; i < rightN; i++) {
    const py = (h / (rightN + 1)) * (i + 1);
    drawChair(w + pad, py);
    idx++;
  }
  for (let i = 0; i < bottomN; i++) {
    const px = w - (w / (bottomN + 1)) * (i + 1);
    drawChair(px, h + pad);
    idx++;
  }
  for (let i = 0; i < leftN; i++) {
    const py = h - (h / (leftN + 1)) * (i + 1);
    drawChair(-pad, py);
    idx++;
  }
  void idx;

  const r = 8;
  ctx.beginPath();
  ctx.moveTo(offsetX + r, offsetY);
  ctx.lineTo(offsetX + w - r, offsetY);
  ctx.quadraticCurveTo(offsetX + w, offsetY, offsetX + w, offsetY + r);
  ctx.lineTo(offsetX + w, offsetY + h - r);
  ctx.quadraticCurveTo(offsetX + w, offsetY + h, offsetX + w - r, offsetY + h);
  ctx.lineTo(offsetX + r, offsetY + h);
  ctx.quadraticCurveTo(offsetX, offsetY + h, offsetX, offsetY + h - r);
  ctx.lineTo(offsetX, offsetY + r);
  ctx.quadraticCurveTo(offsetX, offsetY, offsetX + r, offsetY);
  ctx.closePath();
  ctx.fillStyle = TABLE_FILL;
  ctx.fill();
  ctx.strokeStyle = TABLE_STROKE;
  ctx.lineWidth = 1;
  ctx.stroke();
};

const drawBanquetPreview = (
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  offsetX: number,
  offsetY: number
): void => {
  const r = 10;
  ctx.beginPath();
  ctx.moveTo(offsetX + r, offsetY);
  ctx.lineTo(offsetX + w - r, offsetY);
  ctx.quadraticCurveTo(offsetX + w, offsetY, offsetX + w, offsetY + r);
  ctx.lineTo(offsetX + w, offsetY + h - r);
  ctx.quadraticCurveTo(offsetX + w, offsetY + h, offsetX + w - r, offsetY + h);
  ctx.lineTo(offsetX + r, offsetY + h);
  ctx.quadraticCurveTo(offsetX, offsetY + h, offsetX, offsetY + h - r);
  ctx.lineTo(offsetX, offsetY + r);
  ctx.quadraticCurveTo(offsetX, offsetY, offsetX + r, offsetY);
  ctx.closePath();
  ctx.fillStyle = BANQUET_FILL;
  ctx.fill();
  ctx.strokeStyle = BANQUET_STROKE;
  ctx.lineWidth = 1;
  ctx.stroke();
};

const buildPreviewCanvas = (
  layoutW: number,
  layoutH: number,
  zoom: number,
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number, ox: number, oy: number) => void
): HTMLCanvasElement => {
  const z = Math.max(0.2, Math.min(1.5, zoom));
  const w = layoutW * z;
  const h = layoutH * z;
  const margin = Math.round(16 * z);
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(w + margin * 2);
  canvas.height = Math.ceil(h + margin * 2);
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return canvas;
  }
  draw(ctx, w, h, margin, margin);
  return canvas;
};

/** Attach a canvas drag ghost sized like a layout table/banquet at the current floor zoom. */
export const setInfrastructurePaletteDragImage = (
  e: { dataTransfer: DataTransfer | null },
  kind: "table" | "banquet",
  zoom: number
): void => {
  const dt = e.dataTransfer;
  if (!dt) {
    return;
  }
  const canvas =
    kind === "table"
      ? buildPreviewCanvas(
          DEFAULT_TABLE_LAYOUT.width,
          DEFAULT_TABLE_LAYOUT.height,
          zoom,
          (ctx, w, h, ox, oy) => drawSquareTablePreview(ctx, w, h, DEFAULT_TABLE_LAYOUT.seats, ox, oy)
        )
      : buildPreviewCanvas(DEFAULT_BANQUET_LAYOUT.width, DEFAULT_BANQUET_LAYOUT.height, zoom, drawBanquetPreview);

  const host = document.createElement("div");
  host.style.position = "fixed";
  host.style.left = "-9999px";
  host.style.top = "-9999px";
  host.style.pointerEvents = "none";
  host.appendChild(canvas);
  document.body.appendChild(host);

  const offsetX = canvas.width / 2;
  const offsetY = canvas.height / 2;
  dt.setDragImage(host, offsetX, offsetY);

  window.setTimeout(() => {
    host.remove();
  }, 0);
};
