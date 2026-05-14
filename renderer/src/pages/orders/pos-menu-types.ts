export interface PosVariant {
  id: number;
  name: string;
  price: number;
  has_recipe: boolean;
}

export interface PosModifier {
  id: number;
  name: string;
  price: number;
}

export interface PosItem {
  id: number;
  name: string;
  is_taxable: boolean;
  /** Present in API payload — used server-side for FLOOR_LOCKED filtering; safe to ignore in UI. */
  kitchen_id?: number | null;
  variants: PosVariant[];
  modifiers: PosModifier[];
}

export interface PosCategory {
  id: number;
  name: string;
  sort_order: number;
  items: PosItem[];
}
