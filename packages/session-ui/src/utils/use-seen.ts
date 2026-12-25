import { useCallback, useState, type RefCallback } from "react";

const hasIntersectionObserver = () => typeof IntersectionObserver !== "undefined";

/**
 * Whether the element that has the ref has been on screen, for work that waits until then. True
 * from the start without an `IntersectionObserver`.
 */
export function useSeen(): [seen: boolean, ref: RefCallback<HTMLElement>] {
    const [seen, setSeen] = useState(() => !hasIntersectionObserver());
    const ref = useCallback(
        (element: HTMLElement | null) => {
            if (!element || seen || !hasIntersectionObserver()) return undefined;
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
