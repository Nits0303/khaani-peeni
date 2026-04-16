import { useCallback, useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { ConfirmationModal } from "@renderer/components/modals/ConfirmationModal";
import { Button } from "@renderer/components/ui/button";
import { ApiError, apiGet, apiPost } from "@renderer/lib/api";
import { useToast } from "@renderer/hooks/useToast";
import { useAuthStore } from "@renderer/stores/auth-store";
import { useUIStore } from "@renderer/stores/ui-store";

interface UsagesPayload {
  ingredient_id: number;
  ingredient_name: string;
  variants: { variant_id: number; variant_name: string; item_id: number; item_name: string }[];
  modifiers: { modifier_id: number; modifier_name: string; item_id: number; item_name: string }[];
  templates: { template_id: number; template_name: string }[];
  has_ledger: boolean;
  has_wastage: boolean;
}

export const IngredientUsagesModal = (): JSX.Element | null => {
  const token = useAuthStore((s) => s.token);
  const permissions = useAuthStore((s) => s.permissions);
  const modal = useUIStore((s) => s.ingredientUsageModal);
  const closeModal = useUIStore((s) => s.closeIngredientUsageModal);
  const { showError, showSuccess } = useToast();

  const [data, setData] = useState<UsagesPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  const [removing, setRemoving] = useState(false);

  const canStripFromMenus = permissions.includes("ACCESS_MENU");

  const load = useCallback(async (): Promise<void> => {
    if (!modal || !token) {
      return;
    }
    setLoading(true);
    try {
      const res = await apiGet<UsagesPayload>(`/api/stock/ingredients/${modal.ingredientId}/usages`, token);
      setData(res);
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not load ingredient usages.");
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [modal, token, showError]);

  useEffect(() => {
    if (!modal) {
      setData(null);
      setRemoveOpen(false);
      return;
    }
    void load();
  }, [modal, load]);

  const open = modal != null;

  const recipeRelatedCount =
    (data?.variants.length ?? 0) + (data?.modifiers.length ?? 0) + (data?.templates.length ?? 0);

  const onStripConfirm = async (): Promise<void> => {
    if (!modal || !token || !canStripFromMenus) {
      return;
    }
    setRemoving(true);
    try {
      await apiPost<{ removed_variants: number; removed_modifiers: number; removed_template_lines: number }>(
        `/api/stock/ingredients/${modal.ingredientId}/remove-from-recipe-uses`,
        {},
        token
      );
      setRemoveOpen(false);
      showSuccess(`Removed ${modal.ingredientName} from all variant recipes, modifiers, and templates.`);
      await load();
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not remove ingredient from menus.");
    } finally {
      setRemoving(false);
    }
  };

  if (!open) {
    return null;
  }

  const titleName = modal.ingredientName;

  return (
    <>
      <Dialog.Root
        open
        onOpenChange={(o) => {
          if (!o) {
            closeModal();
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] flex max-h-[85vh] w-full max-w-lg -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-xl focus:outline-none">
            <Dialog.Title className="text-lg font-semibold text-fg-white">Where “{titleName}” is used</Dialog.Title>
            <p className="mt-2 text-sm text-fg-muted">
              Variants, modifiers, and templates below reference this ingredient. Past stock and wastage history stays
              in the ledger with the ingredient name preserved even after you delete this row.
            </p>

            <div className="mt-4 min-h-0 flex-1 overflow-y-auto text-sm">
              {loading ? (
                <p className="text-fg-muted">Loading…</p>
              ) : data ? (
                <div className="space-y-4">
                  {data.has_ledger ? (
                    <p className="rounded-md border border-fg-blue/30 bg-fg-blue/10 px-3 py-2 text-fg-blue">
                      This ingredient has stock ledger entries. Deleting it is still allowed: those lines remain in Stock
                      History with the name stored on each entry.
                    </p>
                  ) : null}
                  {data.has_wastage ? (
                    <p className="rounded-md border border-fg-blue/30 bg-fg-blue/10 px-3 py-2 text-fg-blue">
                      Wastage has been logged for this ingredient. Deleting it keeps those records with the stored name.
                    </p>
                  ) : null}

                  <section>
                    <h3 className="font-semibold text-accent">Item recipes (variants)</h3>
                    {data.variants.length === 0 ? (
                      <p className="mt-1 text-fg-muted">None</p>
                    ) : (
                      <ul className="mt-1 list-inside list-disc space-y-1 text-fg-white">
                        {data.variants.map((v) => (
                          <li key={v.variant_id}>
                            {v.item_name} — {v.variant_name}
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>

                  <section>
                    <h3 className="font-semibold text-accent">Modifiers</h3>
                    {data.modifiers.length === 0 ? (
                      <p className="mt-1 text-fg-muted">None</p>
                    ) : (
                      <ul className="mt-1 list-inside list-disc space-y-1 text-fg-white">
                        {data.modifiers.map((m) => (
                          <li key={m.modifier_id}>
                            {m.item_name} — {m.modifier_name}
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>

                  <section>
                    <h3 className="font-semibold text-accent">Recipe templates</h3>
                    {data.templates.length === 0 ? (
                      <p className="mt-1 text-fg-muted">None</p>
                    ) : (
                      <ul className="mt-1 list-inside list-disc space-y-1 text-fg-white">
                        {data.templates.map((t) => (
                          <li key={t.template_id}>{t.template_name}</li>
                        ))}
                      </ul>
                    )}
                  </section>
                </div>
              ) : (
                <p className="text-fg-muted">Could not load details.</p>
              )}
            </div>

            <div className="mt-6 flex flex-wrap gap-2">
              <Button type="button" variant="secondary" className="flex-1" onClick={() => closeModal()}>
                Close
              </Button>
              {canStripFromMenus && recipeRelatedCount > 0 ? (
                <Button
                  type="button"
                  className="flex-1 bg-fg-red text-white hover:brightness-110"
                  disabled={loading || removing}
                  onClick={() => setRemoveOpen(true)}
                >
                  Remove {titleName} from all…
                </Button>
              ) : null}
              {!canStripFromMenus && recipeRelatedCount > 0 ? (
                <p className="w-full text-xs text-fg-muted">
                  Menu access is required to remove this ingredient from recipes and modifiers. Ask a user with Menu
                  permission.
                </p>
              ) : null}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {removeOpen ? (
        <ConfirmationModal
          open
          title={`Remove ${titleName} from all menus?`}
          description={`This removes the ingredient from ${data?.variants.length ?? 0} variant recipe(s), ${data?.modifiers.length ?? 0} modifier ingredient list(s), and ${data?.templates.length ?? 0} recipe template(s). Other recipe lines are unchanged. This cannot be undone from here (restore via Menu / templates manually).`}
          destructive
          confirmDisabled={removing}
          onCancel={() => setRemoveOpen(false)}
          onConfirm={() => void onStripConfirm()}
        />
      ) : null}
    </>
  );
};
