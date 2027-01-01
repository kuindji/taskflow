import type { SdkSteerState } from "@taskflow/shared";

const LABELS: Record<SdkSteerState, string> = {
    waiting: "Steer · waiting to be read",
    sent: "Steer",
    unread: "Steer · not read",
};

/** What stands under a message sent into a running turn; null for one that started its turn. */
export function steerLabel(steer: SdkSteerState | undefined): string | null {
    // A newer backend may know more states.
    return steer ? (LABELS[steer] ?? null) : null;
}
