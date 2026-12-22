import {
    usageAsOfLabel,
    usagePercentLabel,
    usageStatusLabel,
    type UsageLimitAccount,
} from "@taskflow/shared";

import type { ConnectionState } from "./connection-controller";
import type { UsageLimitsLoad } from "./usage-limits-load";

const UNREACHABLE = "Can't reach this machine.";
const FAILED = "Couldn't load limits.";
const UNSUPPORTED = "Update Taskflow on this machine to see limits.";

interface LimitsPlaceholder {
    text: string;
    /** What "Try again" does; null for no button. */
    action: "reconnect" | "reload" | null;
}

/** What the Limits tab says while it has no rows. */
export function limitsPlaceholder(
    kind: ConnectionState["kind"],
    socketUp: boolean,
    { accounts, status }: UsageLimitsLoad,
): LimitsPlaceholder {
    const say = (text: string, action: LimitsPlaceholder["action"] = null) => ({ text, action });
    if (kind === "unreachable") return say(UNREACHABLE, "reconnect");
    if (kind !== "connecting" && kind !== "connected") return say(UNREACHABLE);
    if (accounts === null && status === "loading") return say("Reading limits…");
    if (!socketUp) return say("Reconnecting…");
    if (status === "unsupported") return say(UNSUPPORTED);
    if (status === "failed") {
        // The next handshake loads again by itself.
        return kind === "connecting" ? say("Connecting…") : say(FAILED, "reload");
    }
    if (accounts !== null) {
        return say("Install and sign in to Claude, Codex or Antigravity to see limits.");
    }
    return say(kind === "connecting" ? "Connecting…" : "Reading limits…");
}

/** The line above rows that couldn't be brought up to date. */
export function limitsNotice(
    kind: ConnectionState["kind"],
    { status }: UsageLimitsLoad,
): string | null {
    if (kind === "unreachable") return UNREACHABLE;
    if (status === "unsupported") return UNSUPPORTED;
    return status === "failed" ? FAILED : null;
}

/** A whole row for VoiceOver. */
export function limitRowLabel(account: UsageLimitAccount): string {
    const { label, plan, weekly, readAt } = account;
    const status = usageStatusLabel(account);
    const used = weekly && `${usagePercentLabel(weekly.usedPercent).replace("%", " percent")} used`;
    return [
        plan ? `${label} ${plan}` : label,
        used ?? (status ? null : "no reading yet"),
        status,
        readAt && usageAsOfLabel(readAt),
    ]
        .filter(Boolean)
        .join(", ");
}
