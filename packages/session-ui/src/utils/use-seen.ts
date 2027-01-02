import { useCallback, useState, type RefCallback } from "react";

const hasIntersectionObserver = () => typeof IntersectionObserver !== "undefined";

let sharedObserver: IntersectionObserver | null = null;
let sharedObserverCtor: typeof IntersectionObserver | null = null;
const elementCallbacks = new WeakMap<Element, () => void>();

function getSharedObserver(): IntersectionObserver | null {
    if (!hasIntersectionObserver()) return null;
    if (typeof IntersectionObserver.prototype?.unobserve !== "function") {
        return null;
    }
    if (!sharedObserver || sharedObserverCtor !== IntersectionObserver) {
        sharedObserverCtor = IntersectionObserver;
        sharedObserver = new IntersectionObserver((entries) => {
            for (const entry of entries) {
                if (!entry.isIntersecting || !entry.target) continue;
                const cb = elementCallbacks.get(entry.target);
                elementCallbacks.delete(entry.target);
                sharedObserver?.unobserve(entry.target);
                cb?.();
            }
        });
    }
    return sharedObserver;
}

/**
 * Whether the element that has the ref has been on screen, for work that waits until then. True
 * from the start without an `IntersectionObserver`.
 */
export function useSeen(): [seen: boolean, ref: RefCallback<HTMLElement>] {
    const [seen, setSeen] = useState(() => !hasIntersectionObserver());
    const ref = useCallback(
        (element: HTMLElement | null) => {
            if (!element || seen || !hasIntersectionObserver()) return undefined;
            const shared = getSharedObserver();
            if (shared) {
                elementCallbacks.set(element, () => setSeen(true));
                shared.observe(element);
                return () => {
                    elementCallbacks.delete(element);
                    shared.unobserve(element);
                };
            }
            const observer = new IntersectionObserver((entries) => {
                if (entries.some((entry) => entry.isIntersecting)) {
                    observer.disconnect();
                    setSeen(true);
                }
            });
            observer.observe(element);
            return () => observer.disconnect();
        },
        [seen],
    );
    return [seen, ref];
}
