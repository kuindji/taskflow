import type { DataDirInfo } from "@taskflow/shared";
import { confirm } from "@/stores/dialog-store";
import { useRestartStore } from "@/stores/restart-store";
import { useSettingsStore } from "@/stores/settings-store";
import { settleDrafts } from "./draft-writes";

function cover(changingDataDir: boolean): void {
    useRestartStore.setState({ changingDataDir });
}

/**
 * Changes the data folder, which restarts Taskflow. The backend is gone before the window could
 * object, so unsent messages are stored first. Null if the owner rather keeps them.
 */
export async function changeDataDir(
    path: string,
    mode?: "overwrite" | "adopt",
    { draftLimitMs }: { draftLimitMs?: number } = {},
): Promise<DataDirInfo | null> {
    let restarting = false;
    cover(true);
    try {
        const { allSaved } = await settleDrafts(draftLimitMs);
        if (!allSaved) {
            cover(false);
            const agreed = await confirm({
                title: "Change Data Folder?",
                description: "Some unsent messages couldn't be saved and will be lost.",
                confirmLabel: "Change anyway",
                cancelLabel: "Cancel",
                variant: "destructive",
            });
            if (!agreed) return null;
            cover(true);
        }
        const result = await useSettingsStore.getState().updateDataDir(path, mode);
        restarting = result.restarting === true;
        return result;
    } finally {
        // It stays until the relaunch.
        if (!restarting) cover(false);
    }
}
