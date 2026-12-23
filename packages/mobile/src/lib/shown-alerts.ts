import type { PushAlertData } from "@taskflow/shared";

/** How long a push can still arrive after its event. */
const PUSH_LIFETIME_MS = 60 * 60_000;

/** Lets an alert show once when it comes both as the in-app banner and as a push. */
export interface ShownAlerts {
    /** Whether to show the banner now; false when its push already showed. */
    showBanner(alert: PushAlertData | null): boolean;
    /** Whether to show a push that arrived while the app is open; false after its banner. */
    showPush(alert: PushAlertData | null): boolean;
}

/** Null for an alert that can't be told apart, such as a test. */
function keyOf(alert: PushAlertData | null): string | null {
    const about = alert?.requestId ?? alert?.outcome;
    return alert?.sessionId && about ? `${alert.device}:${alert.sessionId}:${about}` : null;
}

export function createShownAlerts(now: () => number): ShownAlerts {
    const banners = new Map<string, number>();
    const pushes = new Map<string, number>();

    const show = (alert: PushAlertData | null, as: Map<string, number>, other: typeof as) => {
        const key = keyOf(alert);
        if (key === null) return true;
        for (const shown of [banners, pushes]) {
            for (const [old, at] of shown) {
                if (now() - at > PUSH_LIFETIME_MS) shown.delete(old);
            }
        }
        if (other.has(key)) return false;
        as.set(key, now());
        return true;
    };

    return {
        showBanner: (alert) => show(alert, banners, pushes),
        showPush: (alert) => show(alert, pushes, banners),
    };
}
