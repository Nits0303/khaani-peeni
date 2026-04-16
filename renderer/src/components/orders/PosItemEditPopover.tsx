import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { formatMoney } from "@renderer/lib/format-money";
import { cn } from "@renderer/lib/utils";

export interface PosEditVariantOption {
  id: number;
  name: string;
  price: number;
}

export interface PosEditModifierOption {
  id: number;
  name: string;
  price: number;
}

export interface PosItemEditPopoverProps {
  open: boolean;
  /** Screen rect of the row that opened the popover (for fixed positioning). */
  anchorRect: DOMRect | null;
  /** Max width inside order panel (panel width minus horizontal margins). */
  maxWidthPx: number;
  currencySymbol: string;
  itemName: string;
  variants: PosEditVariantOption[];
  modifiers: PosEditModifierOption[];
  initialVariantId: number;
  initialModifierQty: Record<number, number>;
  /** True when editing a line already sent on a previous KOT. */
  lineIsSent: boolean;
  orderStatus: string;
  onClose: () => void;
  /** Apply current draft (same as blur-outside). Close after this resolves. */
  onApply: (payload: { variantId: number; modifierQty: Record<number, number> }) => void | Promise<void>;
  /** Discard draft (Escape). */
  onDiscard: () => void;
}

export const PosItemEditPopover = ({
  open,
  anchorRect,
  maxWidthPx,
  currencySymbol,
  itemName,
  variants,
  modifiers,
  initialVariantId,
  initialModifierQty,
  lineIsSent,
  orderStatus,
  onClose,
  onApply,
  onDiscard,
}: PosItemEditPopoverProps): JSX.Element | null => {
  const rootRef = useRef<HTMLDivElement>(null);
  const [draftVariantId, setDraftVariantId] = useState(initialVariantId);
  const [draftModQty, setDraftModQty] = useState<Record<number, number>>(initialModifierQty);

  useEffect(() => {
    if (open) {
      setDraftVariantId(initialVariantId);
      setDraftModQty({ ...initialModifierQty });
    }
  }, [open, initialVariantId, initialModifierQty]);

  const applyAndClose = useCallback(async () => {
    await onApply({ variantId: draftVariantId, modifierQty: { ...draftModQty } });
    onClose();
  }, [draftModQty, draftVariantId, onApply, onClose]);

  const discardAndClose = useCallback(() => {
    onDiscard();
    onClose();
  }, [onClose, onDiscard]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.preventDefault();
        discardAndClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, discardAndClose]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onPointerDown = (e: PointerEvent): void => {
      const el = rootRef.current;
      if (!el || el.contains(e.target as Node)) {
        return;
      }
      void applyAndClose();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, [open, applyAndClose]);

  if (!open || !anchorRect) {
    return null;
  }

  const width = Math.max(240, Math.min(maxWidthPx, window.innerWidth - 24));
  const preferredLeft = anchorRect.left + anchorRect.width / 2 - width / 2;
  const left = Math.max(8, Math.min(preferredLeft, window.innerWidth - width - 8));
  const spaceBelow = window.innerHeight - anchorRect.bottom - 12;
  const placeAbove = spaceBelow < 280 && anchorRect.top > 300;
  const top = placeAbove ? Math.max(8, anchorRect.top - 8) : anchorRect.bottom + 6;
  const transform = placeAbove ? "translateY(-100%)" : undefined;

  const showInProcessWarning = lineIsSent && orderStatus === "IN_PROCESS";
  const hasVariants = variants.length > 0;
  const hasModifiers = modifiers.length > 0;
  const variantGridCols = variants.length >= 4 ? "grid-cols-2" : "grid-cols-1";

  const body = (
    <div
      ref={rootRef}
      className="z-[50] flex max-h-[320px] flex-col rounded-lg border border-bg-modal/80 bg-bg-modal p-3 shadow-xl"
      style={{
        position: "fixed",
        top,
        left,
        width,
        maxHeight: 320,
        transform,
      }}
      role="dialog"
      aria-label={`Edit ${itemName}`}
    >
      <div className="mb-2 flex shrink-0 items-start justify-between gap-2 border-b border-bg-card pb-2">
        <p className="min-w-0 flex-1 text-sm font-bold text-fg-white">{itemName}</p>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-8 w-8 shrink-0 text-fg-yellow"
          aria-label="Close"
          onClick={() => void applyAndClose()}
        >
          <X className="h-4 w-4" />
        </Button>
      </div>
      {showInProcessWarning ? (
        <p className="mb-2 shrink-0 rounded-md bg-fg-yellow/15 px-2 py-1.5 text-xs text-fg-yellow">
          This item was already sent to the kitchen and is being prepared. Changing the variant will cancel the sent item and create a new one. The
          kitchen will receive a cancellation notice.
        </p>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className={cn("gap-3", hasVariants && hasModifiers ? "grid grid-cols-2" : "flex flex-col")}>
          {hasVariants ? (
            <div className="min-w-0">
              <p className="mb-1 text-[11px] font-medium text-fg-yellow">Variant</p>
              <div className={cn("grid gap-2", variantGridCols)}>
                {variants.map((v) => {
                  const sel = draftVariantId === v.id;
                  return (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => setDraftVariantId(v.id)}
                      className={cn(
                        "flex min-h-[36px] flex-col justify-center rounded-md px-2 py-1.5 text-left transition-colors",
                        sel ? "bg-accent text-bg-page" : "bg-bg-card text-fg-muted"
                      )}
                    >
                      <span className="text-xs font-medium text-inherit">{v.name}</span>
                      <span className={cn("text-[11px]", sel ? "text-bg-page/90" : "text-fg-muted")}>{formatMoney(currencySymbol, v.price)}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}
          {hasModifiers ? (
            <div className="flex min-h-0 min-w-0 flex-col">
              <p className="mb-1 shrink-0 text-[11px] font-medium text-fg-yellow">Modifiers</p>
              <div className="max-h-[200px] space-y-2 overflow-y-auto pr-1">
                {modifiers.map((m) => {
                  const q = draftModQty[m.id] ?? 0;
                  const priceLine =
                    m.price === 0 ? null : <span className="text-[11px] text-fg-muted">{formatMoney(currencySymbol, m.price)}</span>;
                  return (
                    <div key={m.id} className="flex items-start justify-between gap-2 rounded-md bg-bg-card/80 px-2 py-1.5">
                      <div className="min-w-0">
                        <p className="text-xs text-fg-white">{m.name}</p>
                        {priceLine}
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          className="flex h-6 w-6 items-center justify-center rounded-full bg-bg-modal text-xs text-fg-white hover:brightness-110"
                          onClick={() => setDraftModQty((prev) => ({ ...prev, [m.id]: Math.max(0, (prev[m.id] ?? 0) - 1) }))}
                        >
                          −
                        </button>
                        <span className="w-5 text-center text-xs tabular-nums text-fg-white">{q}</span>
                        <button
                          type="button"
                          className="flex h-6 w-6 items-center justify-center rounded-full bg-bg-modal text-xs text-fg-white hover:brightness-110"
                          onClick={() => setDraftModQty((prev) => ({ ...prev, [m.id]: (prev[m.id] ?? 0) + 1 }))}
                        >
                          +
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>
      </div>
      <div className="mt-3 flex shrink-0 gap-2 border-t border-bg-card pt-2">
        <Button type="button" variant="secondary" className="flex-1" onClick={discardAndClose}>
          Cancel
        </Button>
        <Button type="button" className="flex-1 bg-accent text-bg-page hover:brightness-110" onClick={() => void applyAndClose()}>
          Apply
        </Button>
      </div>
    </div>
  );

  return createPortal(body, document.body);
};
