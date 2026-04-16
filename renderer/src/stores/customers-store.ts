import { create } from "zustand";

/** Inline order-flow customer search result (Sprint 15). */
export interface CustomerSearchHit {
  id: number;
  name: string;
  phone: string | null;
  total_spend: number;
  visit_count: number;
}

interface CustomersState {
  selectedCustomerId: number | null;
  setSelectedCustomerId: (id: number | null) => void;
  customerSearchResults: CustomerSearchHit[];
  setCustomerSearchResults: (rows: CustomerSearchHit[]) => void;
}

export const useCustomersStore = create<CustomersState>((set) => ({
  selectedCustomerId: null,
  setSelectedCustomerId: (selectedCustomerId) => set({ selectedCustomerId }),
  customerSearchResults: [],
  setCustomerSearchResults: (customerSearchResults) => set({ customerSearchResults }),
}));
