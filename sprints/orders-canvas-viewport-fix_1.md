# Orders Canvas Viewport Fix — Auto-Fit + Manual Override Persistence

## Background

The app has a shared `FloorPlanStage` component used by both the Infrastructure module and the Orders module. When the admin sets up a floor layout in Infrastructure and saves it, the zoom level and pan position get saved to the database alongside the layout. The problem is that the Orders module was restoring those same saved values — but Orders has a different canvas size (the sidebar and action bar take up space), so the same zoom and pan causes tables to get clipped or leave awkward empty space.

We already confirmed through codebase analysis that:
- `vw` and `vh` passed to `computeFitToContent` come from the **measured canvas container** via `wrapRef` + `ResizeObserver`, so the fit math itself is correct.
- The issue is purely that Orders is **restoring Infrastructure's saved viewport** instead of calculating its own fresh fit.
- The fix is clean and contained — no changes needed to the fit math or the viewport measurement logic.

---

## What Needs to Be Done

### Part 1 — Stop Orders from using Infrastructure's saved viewport

In `FloorPlanStage.tsx`, there is a `hasSaved` check that decides whether to restore a previously saved zoom/pan or run a fresh auto-fit. Add a new optional prop called `disableSavedViewport` (boolean, default false) to `FloorPlanStage`. When this prop is true, the `hasSaved` condition should always evaluate to false, so the component always falls through to the auto-fit path.

Pass `disableSavedViewport={true}` to the `FloorPlanStage` instance inside `OrdersModulePage`. The Infrastructure instance should not pass this prop, so it continues to restore saved viewports exactly as before.

---

### Part 2 — Let the user manually set their own view in Orders

We want staff to be able to pan and zoom the Orders canvas to whatever position feels comfortable for their workflow, and have that preference remembered permanently — until they change it again.

**How to save the preference:**

Use `localStorage` to store the viewport per floor for the Orders module. The key should be formatted as `orders_viewport_{branchId}_{floorId}` and the value should be a simple JSON object with `scale`, `x`, and `y`.

Add a new optional callback prop to `FloorPlanStage` called `onViewportChange`. This callback receives the current `{ scale, x, y }` and should be fired after the user finishes a manual pan or zoom — specifically on drag end and wheel end events. Do not fire it continuously during drag or on every wheel tick, only when the interaction settles.

In `OrdersModulePage`, pass an `onViewportChange` handler that writes the viewport to localStorage using the key format above.

**How to restore the preference:**

Add another optional prop to `FloorPlanStage` called `initialViewport` which accepts `{ scale, x, y }` or undefined. When this prop is provided and `disableSavedViewport` is true, the component should use `initialViewport` instead of running `computeFitToContent`.

In `OrdersModulePage`, before rendering `FloorPlanStage` for a given floor, check localStorage for `orders_viewport_{branchId}_{floorId}`. If a valid value is found, pass it as `initialViewport`. If nothing is found, pass nothing — the component will auto-fit.

This means:
- First time a staff member visits a floor in Orders → auto-fit runs, tables fill the screen nicely.
- Staff pans or zooms to their preferred view → saved to localStorage.
- Next visit to that floor → their preferred view is restored.
- Different floors each have their own saved preference independently.

---

### Part 3 — Reset View should clear the saved preference

The Orders canvas already has a Reset View button. Update its click handler so that in addition to running `computeFitToContent`, it also **clears the localStorage key** for the current floor (`orders_viewport_{branchId}_{floorId}`). After clearing, the auto-fit runs and becomes the new baseline. If the staff pans or zooms again after a reset, it saves a new preference.

---

## Rules

- Do not change the Infrastructure module's viewport behavior in any way. It should continue to save and restore viewports exactly as it does today.
- Do not add any new database tables or API calls. All Orders viewport persistence happens in localStorage only.
- Do not fire `onViewportChange` during programmatic viewport changes (auto-fit, floor switch, reset). Only fire it on genuine user-initiated pan and zoom interactions.
- The `branchId` needed for the localStorage key is already available in the Orders module from the auth store.
- If localStorage is unavailable or throws, fail silently — auto-fit is always the fallback.
- These changes should be purely additive. No existing Infrastructure or Orders functionality should break.
