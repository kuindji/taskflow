import { supportsSdkMode, type SavedSessionMode, type SessionMode } from "../types/agent";
import type { SessionType } from "../types/flow";

interface SessionModeLaunch {
    mode?: SessionMode;
    useDefaultSessionMode?: true;
    /** Run as CLI when the merged options rule SDK out, instead of failing. */
    cliFallback?: true;
}

/** How to launch an action, flow step or schedule. One saved without a mode is CLI. */
function savedModeLaunch(
    saved: SavedSessionMode | undefined,
    type: SessionType,
): SessionModeLaunch {
    if (supportsSdkMode(type)) {
        if (saved === "sdk") return { mode: "sdk", cliFallback: true };
        if (saved === "default") return { useDefaultSessionMode: true };
    }
    return { mode: "cli" };
}

export { savedModeLaunch };
export type { SessionModeLaunch };
