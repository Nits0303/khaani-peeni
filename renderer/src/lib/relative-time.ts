export const formatRelativeTime = (createdAtMs: number): string => {
  const diff = Date.now() - createdAtMs;
  if (diff < 10_000) {
    return "Just now";
  }
  const mins = Math.floor(diff / 60_000);
  if (mins < 60) {
    return mins <= 1 ? "1 min ago" : `${mins} mins ago`;
  }
  const hours = Math.floor(diff / 3_600_000);
  if (hours < 24) {
    return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
  }
  const days = Math.floor(diff / 86_400_000);
  if (days === 1) {
    return "Yesterday";
  }
  if (days < 7) {
    return `${days} days ago`;
  }
  return new Date(createdAtMs).toLocaleDateString();
};
