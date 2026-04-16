/** Running elapsed from ISO created time: mm:ss below 1h, then h:mm (hours:minutes). */
export const formatRunningElapsed = (createdAtIso: string, nowMs: number): string => {
  const start = new Date(createdAtIso).getTime();
  const sec = Math.max(0, Math.floor((nowMs - start) / 1000));
  if (sec < 3600) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return `${h}:${String(m).padStart(2, "0")}`;
};

export const formatHeldAgo = (heldAtMs: number, nowMs: number): string => {
  const sec = Math.max(0, Math.floor((nowMs - heldAtMs) / 1000));
  const mins = Math.floor(sec / 60);
  if (mins < 1) {
    return "Held just now";
  }
  if (mins === 1) {
    return "Held 1 min ago";
  }
  if (mins < 60) {
    return `Held ${mins} mins ago`;
  }
  const h = Math.floor(mins / 60);
  return `Held ${h}h ago`;
};
