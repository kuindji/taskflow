import {
    ALL_SESSION_MODES,
    SESSION_MODE_LABELS,
    isSessionMode,
    type SavedSessionMode,
} from "@taskflow/shared";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { SettingRow } from "@/components/settings/sections/SettingRow";
import { useSettingsStore } from "@/stores/settings-store";

interface SessionModeSelectProps {
    /** The machine whose default "Default" names; omitted, it is primary's. */
    backendId?: string;
    value: SavedSessionMode;
    onChange: (value: SavedSessionMode) => void;
}

function SessionModeSelect({ backendId, value, onChange }: SessionModeSelectProps) {
    const machineMode = useSettingsStore(
        (s) =>
            (backendId ? s.byBackend[backendId] : s.settings)?.general.defaultSessionMode ?? "cli",
    );
    return (
        <SettingRow
            label="Session Mode"
            hint="CLI runs the agent in a terminal; SDK runs it as a chat">
            <Select
                value={value}
                onValueChange={(next) => onChange(isSessionMode(next) ? next : "default")}>
                <SelectTrigger aria-label="Session Mode">
                    <SelectValue />
                </SelectTrigger>
                <SelectContent>
                    <SelectItem value="default">
                        {`Default (${machineMode === "sdk" ? "SDK" : "CLI"})`}
                    </SelectItem>
                    {ALL_SESSION_MODES.map((mode) => (
                        <SelectItem key={mode} value={mode}>
                            {SESSION_MODE_LABELS[mode]}
                        </SelectItem>
                    ))}
                </SelectContent>
            </Select>
        </SettingRow>
    );
}

export { SessionModeSelect };
