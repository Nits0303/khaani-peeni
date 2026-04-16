export type CustomFieldType = "TEXT" | "NUMBER" | "DATE" | "BOOLEAN";
export type CustomFieldAppliesTo = "ORDER" | "CUSTOMER";

export interface CustomFieldDef {
  id: number;
  field_name: string;
  field_type: CustomFieldType;
  applies_to: CustomFieldAppliesTo;
  is_required: number;
  is_active: number;
  created_at: string;
}

export type CustomFieldValues = Record<string, string | number | boolean>;

export const normalizeCustomFieldValues = (
  defs: CustomFieldDef[],
  values: Record<string, unknown>
): CustomFieldValues => {
  const out: CustomFieldValues = {};
  for (const d of defs) {
    const v = values[d.field_name];
    if (v === undefined || v === null || v === "") {
      continue;
    }
    if (d.field_type === "NUMBER") {
      const n = typeof v === "number" ? v : Number.parseFloat(String(v));
      if (Number.isFinite(n)) {
        out[d.field_name] = n;
      }
      continue;
    }
    if (d.field_type === "BOOLEAN") {
      out[d.field_name] = v === true || v === 1 || v === "1" || v === "true";
      continue;
    }
    out[d.field_name] = String(v);
  }
  return out;
};
