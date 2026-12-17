import type { SessionRef } from "@taskflow/shared";
import type { SdkSessionState } from "@taskflow/session-ui/core";

import type { PillStatus } from "./sidebar-model";

export type SessionView = "gone" | "cli" | "starting" | "chat" | "transcript";

/** Which screen a session gets, from its ref, sidebar status and live store state. */
export function resolveSessionView(
    ref: SessionRef | undefined,
    status: PillStatus,
    sdk: SdkSessionState | undefined,
): SessionView {
    if (!ref) return "gone";
    if (ref.mode !== "sdk") return "cli";
    if (ref.state === "interrupted") return "transcript";
    if (ref.state === "resuming") return "starting";
    const hasItems = (sdk?.itemOrder.length ?? 0) > 0;
    if (status === "initializing" && !hasItems) return "starting";
    return "chat";
}

/** The store's error, or the failed turn's error (a failed turn has no error item). */
export function sessionErrorText(sdk: SdkSessionState | undefined): string | null {
    return sdk?.error ?? sdk?.snapshotMeta.error ?? null;
}

/** True for a transcript whose load failed, so the screen can offer a retry. */
export function shouldReloadTranscript(
    view: SessionView,
    sdk: SdkSessionState | undefined,
): boolean {
    return view === "transcript" && sdk?.connectionState === "error";
}
