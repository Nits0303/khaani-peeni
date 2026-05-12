export type FitToContentRect = {
  canvas_x: number;
  canvas_y: number;
  canvas_width: number;
  canvas_height: number;
};

export type FitResult = {
  scale: number;
  x: number;
  y: number;
};

// Pure utility — no side effects. Returns the scale and position to apply to the Konva Stage to fit all objects into the viewport.
export function computeFitToContent(
  objects: FitToContentRect[],
  viewportWidth: number,
  viewportHeight: number,
  padding = 60
): FitResult {
  if (objects.length === 0) {
    return { scale: 1.0, x: 0, y: 0 };
  }

  const minX = Math.min(...objects.map((o) => o.canvas_x));
  const minY = Math.min(...objects.map((o) => o.canvas_y));
  const maxX = Math.max(...objects.map((o) => o.canvas_x + o.canvas_width));
  const maxY = Math.max(...objects.map((o) => o.canvas_y + o.canvas_height));

  const paddedMinX = minX - padding;
  const paddedMinY = minY - padding;
  const paddedMaxX = maxX + padding;
  const paddedMaxY = maxY + padding;
  const paddedWidth = paddedMaxX - paddedMinX;
  const paddedHeight = paddedMaxY - paddedMinY;

  const scaleX = viewportWidth / paddedWidth;
  const scaleY = viewportHeight / paddedHeight;
  let scale = Math.min(scaleX, scaleY);
  scale = Math.max(0.2, Math.min(scale, 1.0));

  const offsetX = (viewportWidth - paddedWidth * scale) / 2 - paddedMinX * scale;
  const offsetY = (viewportHeight - paddedHeight * scale) / 2 - paddedMinY * scale;
  const x = Math.min(offsetX, 0);
  const y = Math.min(offsetY, 0);

  return { scale, x, y };
}
