import { useEffect, useState } from "react";
import { MSG, type ClaudeSdkInfo } from "@taskflow/shared";
import { onBackendReady } from "@/lib/backend-ready";
import { onEvent, sendRequest } from "@/lib/connection-registry";
import { Switch } from "@/components/ui/switch";
import { SettingRow } from "./SettingRow";

interface ClaudeSdkRowProps {
    backendId: string | null;
    value: boolean;
    onChange: (value: boolean) => void;
}

/** The SDK new Claude sessions use on `backendId`; null while it has not said. */
function useClaudeSdkInfo(backendId: string | null): ClaudeSdkInfo | null {
    const [known, setKnown] = useState<{ backendId: string; info: ClaudeSdkInfo } | null>(null);

    useEffect(() => {
        if (!backendId) return;
        /** Counts what was asked and heard: only the answer to the latest counts. */
        let latest = 0;
        const read = async () => {
            const asked = ++latest;
            const info = await sendRequest<ClaudeSdkInfo>(backendId, MSG.CLAUDE_SDK_INFO, {}).catch(
                // A backend too old to know the message would save the setting and not use it.
                () => null,
            );
            if (asked === latest) setKnown(info && { backendId, info });
        };
        void read();
        const offChanged = onEvent(MSG.CLAUDE_SDK_INFO, (payload, changedId) => {
            if (changedId !== backendId) return;
            latest++;
            setKnown({ backendId, info: payload as ClaudeSdkInfo });
        });
        const offReady = onBackendReady((readyId) => {
            if (readyId === backendId) void read();
        });
        return () => {
            latest++;
            offChanged();
            offReady();
        };
    }, [backendId]);

    return known?.backendId === backendId ? known.info : null;
}

function ClaudeSdkRow({ backendId, value, onChange }: ClaudeSdkRowProps) {
    const info = useClaudeSdkInfo(backendId);
    if (!info) return null;
    return (
        <SettingRow
            label="Use built-in SDK"
            hint={
                info.builtIn
                    ? `SDK sessions use the built-in version ${info.version}.`
                    : `SDK sessions use version ${info.version}, matched to your Claude CLI.`
            }>
            <Switch checked={value} onCheckedChange={onChange} aria-label="Use built-in SDK" />
        </SettingRow>
    );
}

export { ClaudeSdkRow };
