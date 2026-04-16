import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Button } from "@renderer/components/ui/button";
import { Label } from "@renderer/components/ui/label";
import { apiPost, getApiErrorMessage } from "@renderer/lib/api";
import { useUIStore } from "@renderer/stores/ui-store";

const PRIMARY_CUISINES: { id: string; label: string }[] = [
  { id: "general", label: "General / multi-cuisine" },
  { id: "indian", label: "Indian" },
  { id: "chinese", label: "Chinese" },
  { id: "italian", label: "Italian" },
  { id: "mexican", label: "Mexican" },
  { id: "continental", label: "Continental" },
  { id: "thai", label: "Thai" },
  { id: "japanese", label: "Japanese" },
  { id: "mediterranean", label: "Mediterranean" },
  { id: "american_fast_food", label: "American fast food" },
];

const VEG_PROFILES: { id: string; label: string }[] = [
  { id: "mixed", label: "Mixed (veg + non-veg)" },
  { id: "pure_veg", label: "Pure vegetarian kitchen" },
  { id: "non_veg", label: "Non-veg focused" },
];

const CONCEPT_OPTIONS: { id: string; label: string }[] = [
  { id: "cafe", label: "Café" },
  { id: "bakery", label: "Bakery" },
  { id: "dessert", label: "Dessert" },
  { id: "juice_bar", label: "Juice / smoothie bar" },
  { id: "pizza_shop", label: "Pizza" },
  { id: "burger", label: "Burger / QSR" },
  { id: "grill", label: "Grill / BBQ" },
  { id: "seafood", label: "Seafood" },
];

export const StarterIngredientsModal = ({
  open,
  token,
  onClose,
  onApplied,
}: {
  open: boolean;
  token: string | null;
  onClose: () => void;
  onApplied: () => void;
}): JSX.Element | null => {
  const addToast = useUIStore((s) => s.addToast);
  const [primary, setPrimary] = useState("indian");
  const [secondary, setSecondary] = useState("");
  const [veg, setVeg] = useState("mixed");
  const [concepts, setConcepts] = useState<Set<string>>(() => new Set());
  const [includeUniversal, setIncludeUniversal] = useState(true);
  const [persistOutlet, setPersistOutlet] = useState(true);
  const [busy, setBusy] = useState(false);

  if (!open) {
    return null;
  }

  const toggleConcept = (id: string): void => {
    setConcepts((prev) => {
      const n = new Set(prev);
      if (n.has(id)) {
        n.delete(id);
      } else {
        n.add(id);
      }
      return n;
    });
  };

  const apply = async (): Promise<void> => {
    if (!token) {
      return;
    }
    setBusy(true);
    try {
      const res = await apiPost<{
        inserted: number;
        skipped: number;
        total_suggested: number;
      }>(
        "/api/stock/ingredients/apply-starter-packs",
        {
          primary_cuisine: primary,
          secondary_cuisine: secondary.trim() || null,
          veg_profile: veg,
          concept_flags: [...concepts],
          include_universal: includeUniversal,
          persist_outlet_profile: persistOutlet,
        },
        token
      );
      addToast(
        "success",
        `Added ${res.inserted} ingredients (${res.skipped} already existed). Review units in Live Stock.`
      );
      onApplied();
      onClose();
    } catch (e: unknown) {
      addToast("error", getApiErrorMessage(e, "Could not apply starter ingredients."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] max-h-[min(90vh,520px)] w-full max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-xl">
          <Dialog.Title className="text-lg font-semibold text-fg-white">Starter ingredients</Dialog.Title>
          <p className="mt-2 text-sm text-fg-muted">
            Suggested stock items for your kitchen type. Existing ingredients (same name, case-insensitive) are skipped. No stock
            quantities are added — set those in Live Stock after.
          </p>
          <div className="mt-4 space-y-4">
            <div>
              <Label>Primary cuisine</Label>
              <select
                className="mt-1 w-full rounded-md border border-bg-modal bg-bg-page px-3 py-2 text-sm text-fg-white"
                value={primary}
                onChange={(e) => setPrimary(e.target.value)}
              >
                {PRIMARY_CUISINES.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label>Secondary cuisine (optional)</Label>
              <select
                className="mt-1 w-full rounded-md border border-bg-modal bg-bg-page px-3 py-2 text-sm text-fg-white"
                value={secondary}
                onChange={(e) => setSecondary(e.target.value)}
              >
                <option value="">None</option>
                {PRIMARY_CUISINES.filter((c) => c.id !== primary).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label>Kitchen type</Label>
              <select
                className="mt-1 w-full rounded-md border border-bg-modal bg-bg-page px-3 py-2 text-sm text-fg-white"
                value={veg}
                onChange={(e) => setVeg(e.target.value)}
              >
                {VEG_PROFILES.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label className="mb-2 block">Concept add-ons (optional)</Label>
              <div className="flex flex-wrap gap-2">
                {CONCEPT_OPTIONS.map((c) => (
                  <label key={c.id} className="flex cursor-pointer items-center gap-1.5 text-sm text-fg-muted">
                    <input
                      type="checkbox"
                      checked={concepts.has(c.id)}
                      onChange={() => toggleConcept(c.id)}
                      className="accent-accent"
                    />
                    {c.label}
                  </label>
                ))}
              </div>
            </div>
            <label className="flex items-center gap-2 text-sm text-fg-muted">
              <input
                type="checkbox"
                checked={includeUniversal}
                onChange={(e) => setIncludeUniversal(e.target.checked)}
                className="accent-accent"
              />
              Include universal basics (salt, oil, produce, dairy, …)
            </label>
            <label className="flex items-center gap-2 text-sm text-fg-muted">
              <input
                type="checkbox"
                checked={persistOutlet}
                onChange={(e) => setPersistOutlet(e.target.checked)}
                className="accent-accent"
              />
              Save kitchen profile to restaurant settings (for reference)
            </label>
          </div>
          <div className="mt-6 flex gap-2">
            <Button type="button" variant="secondary" className="flex-1" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button type="button" className="flex-1 bg-accent text-bg-page" disabled={busy} onClick={() => void apply()}>
              {busy ? "Applying…" : "Apply suggestions"}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
