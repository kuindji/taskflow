import { useRestartStore } from "@/stores/restart-store";
import { settleDrafts } from "./draft-writes";
import { unsavedReport } from "./unsaved-work";

/** Covers the page when main is about to restart, and answers with what would be lost. */
export function startWindowFreeze({ draftLimitMs }: { draftLimitMs?: number } = {}): () => void {
    const bridge = window.taskflow;
    if (!bridge) return () => {};
    const offFreeze = bridge.onFreezeWindow(async () => {
        useRestartStore.setState({ frozen: true });
        // What was typed just before may still be on its way to the report.
        await new Promise((resolve) => setTimeout(resolve, 0));
        await settleDrafts(draftLimitMs);
        return unsavedReport();
    });
    const offRelease = bridge.onReleaseWindow(() => {
        useRestartStore.setState({ frozen: false });
    });
    return () => {
        offFreeze();
        offRelease();
    };
}
