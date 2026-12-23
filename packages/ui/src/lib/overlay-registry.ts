import { useCallback, useLayoutEffect, type Ref, type RefObject } from "react";
import { captureExit, leaveExitGhost, releaseExit, type ExitSnapshot } from "./exit-ghost";

const overlays = new Set<HTMLElement>();
const subscribers = new Set<() => void>();
export function notifyOverlaysChanged(): void {
    for (const cb of subscribers) cb();
}
/** Adds an overlay without telling subscribers. The returned function removes it, as quietly. */
function track(el: HTMLElement): () => boolean {
    overlays.add(el);
    const resize = new ResizeObserver(notifyOverlaysChanged);
    resize.observe(el);
    const changes = new MutationObserver(notifyOverlaysChanged);
    const options = { attributes: true, attributeFilter: ["style", "hidden"] };
    changes.observe(el, options);
    if (el.parentElement) changes.observe(el.parentElement, options);
    return () => {
        resize.disconnect();
        changes.disconnect();
        return overlays.delete(el);
    };
}
export function registerOverlay(el: HTMLElement): () => void {
    const untrack = track(el);
    notifyOverlaysChanged();
    return () => {
        if (untrack()) notifyOverlaysChanged();
    };
}
export function subscribeOverlays(cb: () => void): () => void {
    subscribers.add(cb);
    return () => {
        subscribers.delete(cb);
    };
}
export function overlayRects(): DOMRect[] {
    return [...overlays]
        .filter((el) => !el.hidden)
        .map((el) => mounted.get(el)?.exit?.rect ?? el.getBoundingClientRect());
}

/** An overlay held by `useOverlayRef`, from its first attach until it is known to be closed. */
interface MountedOverlay {
    refs: number;
    untrack: () => boolean;
    /** Set between a ref's cleanup and the microtask that finds out what it meant. */
    exit: ExitSnapshot | null;
    settling: boolean;
}
const mounted = new Map<HTMLElement, MountedOverlay>();

/**
 * A ref's cleanup runs while the element is still in the document, sometimes twice for one
 * close, and also on a re-render that only changes the ref. So the overlay stays registered
 * until a microtask later, when the element is either gone or attached again.
 */
function mountOverlay(el: HTMLElement): () => void {
    let overlay = mounted.get(el);
    if (overlay) overlay.refs++;
    else {
        overlay = { refs: 1, untrack: track(el), exit: null, settling: false };
        mounted.set(el, overlay);
        notifyOverlaysChanged();
    }
    const current = overlay;
    return () => {
        current.refs--;
        if (current.settling) return;
        current.settling = true;
        const inner = [...mounted.keys()].filter((other) => other !== el && el.contains(other));
        current.exit = captureExit(el, inner);
        queueMicrotask(() => settleOverlay(el, current));
    };
}

function settleOverlay(el: HTMLElement, overlay: MountedOverlay): void {
    const { exit } = overlay;
    overlay.exit = null;
    overlay.settling = false;
    if (overlay.refs > 0) {
        if (exit) releaseExit(exit);
        return;
    }
    mounted.delete(el);
    try {
        if (exit && !el.isConnected) {
            let untrackGhost: (() => boolean) | undefined;
            const ghost = leaveExitGhost(exit, () => {
                if (untrackGhost?.()) notifyOverlaysChanged();
            });
            // The copy takes over before the overlay goes, so subscribers never see a gap.
            if (ghost) untrackGhost = track(ghost);
        }
    } finally {
        // A failed copy must not leave the closed overlay registered.
        if (exit) releaseExit(exit);
        if (overlay.untrack()) notifyOverlaysChanged();
    }
}

export function useRegisterOverlay(ref: RefObject<HTMLElement | null>, open: boolean): void {
    useLayoutEffect(() => {
        if (open && ref.current) return registerOverlay(ref.current);
    }, [ref, open]);
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
    if (typeof ref === "function") return ref(value);
    if (ref) ref.current = value;
}

// Radix mounts its content inside a portal after the wrapper's effects ran.
// A callback ref follows that element's actual lifetime, and leaves a fading copy at its end.
export function useOverlayRef<T extends HTMLElement>(forwardedRef?: Ref<T>) {
    return useCallback(
        (el: T | null) => {
            let cleanup: (() => void) | undefined;
            if (el) cleanup = mountOverlay(el);
            const forwardedCleanup = assignRef(forwardedRef, el);
            return () => {
                cleanup?.();
                if (typeof forwardedCleanup === "function") forwardedCleanup();
                else assignRef(forwardedRef, null);
            };
        },
        [forwardedRef],
    );
}
