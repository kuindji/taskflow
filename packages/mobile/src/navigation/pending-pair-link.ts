type PairLink = { origin: string; code: string };

/**
 * The last `taskflow://pair` link the owner hasn't confirmed or dismissed. It outlives a
 * navigator reset (a revocation found on startup), so the filled-in form comes back. Links that
 * paired are remembered, so a confirmation re-opened by a reset mid-pairing closes itself.
 */
let pending: PairLink | null = null;
const paired = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;

const keyOf = (link: PairLink) => `${link.origin}|${link.code}`;

export const pendingPairLink = {
    get: () => pending,
    set: (link: PairLink) => {
        pending = link;
    },
    clear: () => {
        pending = null;
    },
    markPaired: (link: PairLink) => {
        paired.add(keyOf(link));
        if (pending && keyOf(pending) === keyOf(link)) pending = null;
        version += 1;
        for (const listener of listeners) listener();
    },
    wasPaired: (link: Partial<PairLink> | undefined) =>
        link?.origin !== undefined &&
        link.code !== undefined &&
        paired.has(keyOf({ origin: link.origin, code: link.code })),
    version: () => version,
    subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => {
            listeners.delete(listener);
        };
    },
};
