import { create } from "zustand";

/** Sprint 18 — LSS socket lost >10s: show isolated-mode banner. */
interface LssState {
  showLostServerBanner: boolean;
  setShowLostServerBanner: (v: boolean) => void;
}

export const useLssConnectionStore = create<LssState>((set) => ({
  showLostServerBanner: false,
  setShowLostServerBanner: (v) => set({ showLostServerBanner: v }),
}));
