import { useEffect, useState } from "react";
import type { OpenAtLoginState } from "@taskflow/shared";
import { Switch } from "@/components/ui/switch";
import { SettingRow } from "./SettingRow";

/** About this machine's app, whichever machine the other settings belong to. */
export function OpenAtLoginRow() {
    const [state, setState] = useState<OpenAtLoginState | null>(null);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        let active = true;
        window.taskflow?.getOpenAtLogin().then(
            (value) => {
                if (active) setState(value);
            },
            // Without an answer there is nothing to switch.
            () => {},
        );
        return () => {
            active = false;
        };
    }, []);

    if (state === null) return null;

    const change = async (enabled: boolean) => {
        setError(null);
        try {
            const next = (await window.taskflow?.setOpenAtLogin(enabled)) ?? null;
            setState(next);
            if (enabled && next === "off") setError("The system didn't accept the change.");
        } catch {
            setError("Couldn't change this setting.");
        }
    };

    const note =
        error ??
        (state === "needs-approval"
            ? "Not allowed yet: turn Taskflow on in System Settings > General > Login Items."
            : null);

    return (
        <div>
            <SettingRow
                label="Open at login"
                hint="Start Taskflow when you log in to this computer."
                className="px-3 py-2">
                <Switch
                    id="open-at-login"
                    aria-label="Open at login"
                    checked={state !== "off"}
                    onCheckedChange={(enabled) => void change(enabled)}
                />
            </SettingRow>
            {note && (
                <p role="status" className="text-muted-foreground text-xxs px-3">
                    {note}
                </p>
            )}
        </div>
    );
}
