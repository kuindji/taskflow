import { useCallback, type Ref } from "react";
import { useOverlayRef } from "./overlay-registry";

/**
 * The sidebar and the toolbars drag the window, and macOS keeps clicks on them to itself. This
 * suspends that: the page gets the clicks, and what is under the cover still receives them.
 */
function coverDragAreas(): () => void {
    const cover = document.createElement("div");
    cover.dataset.slot = "drag-area-cover";
    cover.ariaHidden = "true";
    cover.className = "pointer-events-none fixed inset-0 [-webkit-app-region:no-drag]";
    document.body.append(cover);
    return () => cover.remove();
}

/** `useOverlayRef` for a surface that closes on a click anywhere outside it. */
export function useDismissableOverlayRef<T extends HTMLElement>(forwardedRef?: Ref<T>) {
    const overlayRef = useOverlayRef(forwardedRef);
    return useCallback(
        (el: T | null) => {
            const uncover = el ? coverDragAreas() : undefined;
            const cleanup = overlayRef(el);
            return () => {
                uncover?.();
                cleanup();
            };
        },
        [overlayRef],
    );
}
