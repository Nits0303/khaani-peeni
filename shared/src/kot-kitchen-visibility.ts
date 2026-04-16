/** KOT batch should appear on the live kitchen board only if at least one line is still active (not cancelled). */
export const kotBatchHasActionableKitchenLines = (
  items: readonly { is_cancelled_line?: boolean }[]
): boolean => {
  if (items.length === 0) {
    return false;
  }
  return items.some((i) => !i.is_cancelled_line);
};
