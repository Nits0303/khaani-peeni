import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

export type AnalyticsTab = "summary" | "sales" | "operational" | "financial" | "inventory" | "banquet";

export type DatePreset = "TODAY" | "YESTERDAY" | "LAST_7" | "THIS_MONTH" | "CUSTOM";

export type OrderTypeFilter = "ALL" | "DINE_IN" | "TAKEAWAY" | "DELIVERY";
export type PaymentFilter = "ALL" | "PAID" | "NOT_PAID";

export const analyticsFilterKey = (p: {
  dateFrom: string;
  dateTo: string;
  orderType: OrderTypeFilter;
  paymentStatus: PaymentFilter;
}): string => `${p.dateFrom}_${p.dateTo}_${p.orderType}_${p.paymentStatus}`;

type UnknownRecord = Record<string, unknown>;

export type ExportFormat = "csv" | "pdf";

export interface AnalyticsStoreState {
  activeTab: AnalyticsTab;
  dateFrom: string;
  dateTo: string;
  datePreset: DatePreset;
  orderType: OrderTypeFilter;
  paymentStatus: PaymentFilter;
  /** Last-chosen export format per session — remembered so the split-button label sticks. */
  exportFormatPref: ExportFormat;
  /** In-memory cache of API payloads keyed by `analyticsFilterKey` + section. */
  dataByKey: Record<string, UnknownRecord>;
  setTab: (tab: AnalyticsTab) => void;
  setDateRange: (from: string, to: string, preset: DatePreset) => void;
  setOrderType: (t: OrderTypeFilter) => void;
  setPaymentStatus: (p: PaymentFilter) => void;
  setExportFormatPref: (f: ExportFormat) => void;
  setData: (filterKey: string, section: string, payload: UnknownRecord) => void;
  clearDataCache: () => void;
}

const todayYmdInZone = (timeZone: string): string => {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
};

const addDaysYmd = (ymd: string, days: number): string => {
  const [y, m, d] = ymd.split("-").map((x) => Number.parseInt(x, 10));
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
};

const monthStartYmd = (todayYmd: string): string => `${todayYmd.slice(0, 7)}-01`;

export const computePresetRange = (
  preset: DatePreset,
  timeZone: string,
  customFrom?: string,
  customTo?: string
): { from: string; to: string } => {
  const today = todayYmdInZone(timeZone);
  if (preset === "TODAY") {
    return { from: today, to: today };
  }
  if (preset === "YESTERDAY") {
    const y = addDaysYmd(today, -1);
    return { from: y, to: y };
  }
  if (preset === "LAST_7") {
    return { from: addDaysYmd(today, -6), to: today };
  }
  if (preset === "THIS_MONTH") {
    return { from: monthStartYmd(today), to: today };
  }
  const from = customFrom && /^\d{4}-\d{2}-\d{2}$/.test(customFrom) ? customFrom : today;
  const to = customTo && /^\d{4}-\d{2}-\d{2}$/.test(customTo) ? customTo : today;
  return from <= to ? { from, to } : { from: to, to: from };
};

export const useAnalyticsStore = create<AnalyticsStoreState>()(
  persist(
    (set) => ({
      activeTab: "summary",
      dateFrom: new Date().toISOString().slice(0, 10),
      dateTo: new Date().toISOString().slice(0, 10),
      datePreset: "TODAY",
      orderType: "ALL",
      paymentStatus: "ALL",
      exportFormatPref: "csv",
      dataByKey: {},
      setTab: (tab) => set({ activeTab: tab }),
      setDateRange: (dateFrom, dateTo, datePreset) => set({ dateFrom, dateTo, datePreset }),
      setOrderType: (orderType) => set({ orderType }),
      setPaymentStatus: (paymentStatus) => set({ paymentStatus }),
      setExportFormatPref: (exportFormatPref) => set({ exportFormatPref }),
      setData: (filterKey, section, payload) =>
        set((s) => ({
          dataByKey: {
            ...s.dataByKey,
            [`${filterKey}::${section}`]: payload,
          },
        })),
      clearDataCache: () => set({ dataByKey: {} }),
    }),
    {
      name: "khaani-peeni-analytics",
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({
        activeTab: s.activeTab,
        dateFrom: s.dateFrom,
        dateTo: s.dateTo,
        datePreset: s.datePreset,
        orderType: s.orderType,
        paymentStatus: s.paymentStatus,
        exportFormatPref: s.exportFormatPref,
      }),
    }
  )
);
