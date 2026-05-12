/**
 * Persistence helpers for the "warnings seen" indicator on the sidebar profile
 * card. We store the highest warning id the current user has already
 * acknowledged (by visiting the Warnings section of their Profile page) in
 * localStorage, keyed by user id. Any warning with a higher id is treated as
 * "unseen" and triggers a red border on the sidebar profile card.
 */

const STORAGE_KEY_PREFIX = "khaani-peeni:warnings:lastSeenId:";

const keyFor = (userId: number): string => `${STORAGE_KEY_PREFIX}${userId}`;

export const getLastSeenWarningId = (userId: number): number => {
  if (!Number.isInteger(userId) || typeof window === "undefined") {
    return 0;
  }
  try {
    const raw = window.localStorage.getItem(keyFor(userId));
    if (!raw) {
      return 0;
    }
    const n = Number.parseInt(raw, 10);
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
};

export const setLastSeenWarningId = (userId: number, warningId: number): void => {
  if (!Number.isInteger(userId) || !Number.isInteger(warningId) || typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(keyFor(userId), String(warningId));
  } catch {
    /* localStorage write failures are non-fatal */
  }
};
