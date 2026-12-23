import type { DesktopUpdateState } from "@taskflow/shared";

interface RestartMenuItem {
    id: string;
    label: string;
    enabled: boolean;
    /** `update` and `restart` start the wait for the chats. */
    action: "check" | "retry" | "update" | "restart" | "show-wait";
}

function updateMenuItem(state: DesktopUpdateState): RestartMenuItem {
    const id = "check-for-updates";
    switch (state.status) {
        case "checking":
            return { id, label: "Checking for Updates…", enabled: false, action: "check" };
        case "downloading":
            return {
                id,
                label: `Downloading v${state.availableVersion ?? ""}…`,
                enabled: false,
                action: "check",
            };
        case "installing":
            return { id, label: "Installing Update…", enabled: false, action: "check" };
    }
    if (state.errorContext === "download" && state.canRetry) {
        return { id, label: "Retry Update Download", enabled: true, action: "retry" };
    }
    if (state.status === "ready" && state.downloadedVersion !== null) {
        const label =
            state.errorContext === "install"
                ? "Retry Update Installation"
                : `Restart to Update to v${state.downloadedVersion}`;
        return { id, label, enabled: true, action: "update" };
    }
    return { id, label: "Check for Updates…", enabled: true, action: "check" };
}

/** The menu items that update or restart Taskflow. */
function restartMenuItems(update: DesktopUpdateState, restarting: boolean): RestartMenuItem[] {
    if (restarting) {
        return [
            {
                id: "waiting-to-restart",
                label: "Waiting to Restart…",
                enabled: true,
                action: "show-wait",
            },
        ];
    }
    const updateItem = updateMenuItem(update);
    // Updating restarts too.
    if (updateItem.action === "update") return [updateItem];
    return [
        updateItem,
        { id: "restart-taskflow", label: "Restart Taskflow…", enabled: true, action: "restart" },
    ];
}

export { restartMenuItems };
export type { RestartMenuItem };
