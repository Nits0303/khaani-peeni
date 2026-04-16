import { create } from "zustand";

export interface PinStaffMember {
  id: number;
  name: string;
  roleName: string;
}

export interface SetupStatusPayload {
  setupComplete: boolean;
  activeStaff?: PinStaffMember[];
}

interface BootstrapState {
  setupComplete: boolean;
  pinStaff: PinStaffMember[];
  applySetupStatus: (payload: SetupStatusPayload) => void;
}

export const useBootstrapStore = create<BootstrapState>((set) => ({
  setupComplete: false,
  pinStaff: [],
  applySetupStatus: (payload) =>
    set({
      setupComplete: payload.setupComplete,
      pinStaff: payload.activeStaff ?? [],
    }),
}));
