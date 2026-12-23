import {
    supportsSdkMode,
    type SavedSessionMode,
    type ScheduleSessionType,
    type SessionType,
} from "@taskflow/shared";

/** The mode an editor opens with. An item from before the setting runs as CLI. */
function editedMode(item: { sessionMode?: SavedSessionMode } | null): SavedSessionMode {
    return item ? (item.sessionMode ?? "cli") : "default";
}

/** The mode to save. `""` is the machine's default agent, known only at launch. */
function savableMode(
    type: SessionType | ScheduleSessionType | "",
    mode: SavedSessionMode,
): SavedSessionMode | undefined {
    return type === "" || supportsSdkMode(type) ? mode : undefined;
}

export { editedMode, savableMode };
