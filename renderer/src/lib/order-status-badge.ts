/** Sprint 11 — consistent order status styling across Orders module. */
export const orderStatusBadge = (status: string): { className: string; label: string } => {
  const u = status.trim().toUpperCase().replace(/\s+/g, "_");
  if (u === "PENDING") {
    return { className: "bg-bg-modal text-fg-muted", label: "PENDING" };
  }
  if (u === "IN_PROCESS") {
    return { className: "bg-orange-500/20 text-orange-300", label: "IN PROCESS" };
  }
  if (u === "COMPLETED") {
    return { className: "bg-blue-500/20 text-blue-300", label: "COMPLETED" };
  }
  if (u === "BILLED") {
    return { className: "bg-fg-green/20 text-fg-green", label: "BILLED" };
  }
  if (u === "CANCELLED") {
    return { className: "bg-red-500/25 text-red-300", label: "CANCELLED" };
  }
  return { className: "bg-bg-modal text-fg-muted", label: status.replace(/_/g, " ") };
};
