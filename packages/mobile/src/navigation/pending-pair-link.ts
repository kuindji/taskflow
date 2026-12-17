/**
 * The last `taskflow://pair` link the owner hasn't confirmed or dismissed. It outlives a
 * navigator reset (a revocation found on startup), so the filled-in form comes back.
 */
let pending: { origin: string; code: string } | null = null;

export const pendingPairLink = {
    get: () => pending,
    set: (link: { origin: string; code: string }) => {
        pending = link;
    },
    clear: () => {
        pending = null;
    },
};
