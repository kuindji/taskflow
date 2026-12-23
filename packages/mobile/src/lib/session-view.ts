import type { SessionRef } from "@taskflow/shared";
import type { SdkSessionState } from "@taskflow/session-ui/core";

import type { PillStatus } from "./sidebar-model";

export type SessionView =
    "gone" | "terminal" | "saved-terminal" | "starting" | "chat" | "transcript";

/** Instead of a terminal, on a machine whose Taskflow has none for this app. */
export const TERMINALS_OUTDATED = "Update Taskflow on this machine to open terminals here.";

/** Which screen a session gets, from its ref, sidebar status and live store state. */
export function resolveSessionView(
    ref: SessionRef | undefined,
    status: PillStatus,
    sdk: SdkSessionState | undefined,
): SessionView {
    if (!ref) return "gone";
    const isChat = ref.mode === "sdk";
    if (ref.state === "interrupted") return isChat ? "transcript" : "saved-terminal";
    if (ref.state === "resuming") return "starting";
    if (!isChat) return "terminal";
    // A session with no turn yet reports `initializing` as its global status until the first
    // prompt, so that alone isn't "starting": wait only while the session itself is coming up.
    // A failed first subscription leaves the snapshot `initializing`; show the chat, which carries
    // the error and a retry, instead of waiting forever.
    if (sdk?.connectionState === "error") return "chat";
    const hasItems = (sdk?.itemOrder.length ?? 0) > 0;
    const comingUp =
        sdk === undefined ||
        sdk.connectionState === "loading" ||
        sdk.snapshotMeta.state === "initializing";
    if (status === "initializing" && !hasItems && comingUp) return "starting";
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
