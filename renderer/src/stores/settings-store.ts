import { create } from "zustand";
import { ApiError, apiGet } from "@renderer/lib/api";

export interface OutletApiPayload {
  shopName: string;
  businessType: string;
  businessTypes: string[];
  currencySymbol: string;
  currencyCode: string;
  timezone: string;
  gstin: string | null;
  fssaiNumber: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  logoPath: string | null;
  taxMode: string;
  taxCalcMode: string;
  gstRate: number;
  branchId: string;
  setupComplete: number;
  dailySalesTarget: number | null;
  updatedAt: string;
}

export interface OutletSettingsCache {
  shopName: string | null;
  currencySymbol: string | null;
  currencyCode: string | null;
  timezone: string | null;
  businessType: string | null;
  businessTypes: string[];
  taxMode: string | null;
  taxCalcMode: string | null;
  gstRate: number | null;
  dailySalesTarget: number | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  logoPath: string | null;
}

const emptyCache = (): OutletSettingsCache => ({
  shopName: null,
  currencySymbol: null,
  currencyCode: null,
  timezone: null,
  businessType: null,
  businessTypes: [],
  taxMode: null,
  taxCalcMode: null,
  gstRate: null,
  dailySalesTarget: null,
  address: null,
  phone: null,
  email: null,
  logoPath: null,
});

const cacheFromPayload = (data: OutletApiPayload): OutletSettingsCache => ({
  shopName: data.shopName,
  currencySymbol: data.currencySymbol,
  currencyCode: data.currencyCode,
  timezone: data.timezone,
  businessType: data.businessType,
  businessTypes: Array.isArray(data.businessTypes) ? data.businessTypes : [data.businessType].filter(Boolean),
  taxMode: data.taxMode,
  taxCalcMode: data.taxCalcMode,
  gstRate: data.gstRate,
  dailySalesTarget: data.dailySalesTarget,
  address: data.address,
  phone: data.phone,
  email: data.email,
  logoPath: data.logoPath,
});

interface SettingsState {
  outlet: OutletSettingsCache;
  applyFromApi: (data: OutletApiPayload) => void;
  patchOutletIdentity: (patch: Partial<Pick<OutletSettingsCache, "shopName" | "address" | "phone" | "email" | "logoPath">>) => void;
  fetchOutlet: (token?: string | null) => Promise<void>;
  reset: () => void;
}

export const useSettingsStore = create<SettingsState>((set) => ({
  outlet: emptyCache(),

  applyFromApi: (data) => {
    set({ outlet: cacheFromPayload(data) });
  },

  patchOutletIdentity: (patch) => {
    set((s) => ({ outlet: { ...s.outlet, ...patch } }));
  },

  fetchOutlet: async (token) => {
    try {
      const data = await apiGet<OutletApiPayload>("/api/settings/outlet", token ?? undefined);
      set({ outlet: cacheFromPayload(data) });
    } catch (e) {
      if (e instanceof ApiError && (e.code === "FORBIDDEN" || e.code === "AUTH_REQUIRED")) {
        return;
      }
      /* ignore other errors on background prefetch */
    }
  },

  reset: () => {
    set({ outlet: emptyCache() });
  },
}));
