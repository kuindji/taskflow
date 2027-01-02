import { useEffect, useRef, useState } from "react";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { SettingInput } from "@/components/settings/SettingInput";
import { Button } from "@/components/ui/button";
import type { RemoteAgentSettings } from "@taskflow/shared";
import { SettingRow } from "./SettingRow";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";

interface RemoteAgentStatus {
    running: boolean;
    start: () => Promise<void>;
    stop: () => Promise<void>;
}

interface RemoteSectionProps {
    settings: RemoteAgentSettings;
    remoteAgent: RemoteAgentStatus;
    onUpdate: (partial: Partial<RemoteAgentSettings>) => void;
}

function RemoteSection({ settings, remoteAgent, onUpdate }: RemoteSectionProps) {
    const [appNameDraft, setAppNameDraft] = useState(settings.appName);
    const appNameDraftRef = useRef(appNameDraft);
    const savedAppNameRef = useRef(settings.appName);
    const onUpdateRef = useRef(onUpdate);

    useEffect(() => {
        appNameDraftRef.current = appNameDraft;
        savedAppNameRef.current = settings.appName;
        onUpdateRef.current = onUpdate;
    }, [appNameDraft, settings.appName, onUpdate]);

    useEffect(() => {
        setAppNameDraft(settings.appName);
    }, [settings.appName]);

    useEffect(() => {
        return () => {
            if (appNameDraftRef.current !== savedAppNameRef.current) {
                onUpdateRef.current({ appName: appNameDraftRef.current });
            }
        };
    }, []);

    const commitAppName = () => {
        if (appNameDraft !== settings.appName) {
            onUpdate({ appName: appNameDraft });
        }
    };

    return (
        <>
            <SettingRow
                label="Auto Start"
                hint="Start remote agent when Taskflow launches"
                className="h-7">
                <div className="flex items-center gap-2.5">
                    <Switch
                        id="remote-auto-start"
                        checked={settings.autoStart}
                        onCheckedChange={(autoStart: boolean) => onUpdate({ autoStart })}
                    />
                    <Label htmlFor="remote-auto-start" className="cursor-pointer">
                        {settings.autoStart ? "Enabled" : "Disabled"}
                    </Label>
                </div>
            </SettingRow>
            <SettingRow label="App Name" hint="Display name for this instance on remote apps">
                <SettingInput
                    className="w-[180px]"
                    placeholder="Auto-generated"
                    value={appNameDraft}
                    onChange={(e) => setAppNameDraft(e.target.value)}
                    onBlur={commitAppName}
                    onKeyDown={(e) => {
                        if (e.key === "Enter") {
                            commitAppName();
                            e.currentTarget.blur();
                        }
                    }}
                />
            </SettingRow>
            <SettingRow label="Headless" hint="Run without showing a session tab" className="h-7">
                <div className="flex items-center gap-2.5">
                    <Switch
                        id="remote-headless"
                        checked={settings.headless}
                        onCheckedChange={(headless: boolean) => onUpdate({ headless })}
                    />
                    <Label htmlFor="remote-headless" className="cursor-pointer">
                        {settings.headless ? "Enabled" : "Disabled"}
                    </Label>
                </div>
            </SettingRow>
            <SettingRow
                label="Permission Mode"
                hint="Permission mode for the remotely controlled Claude session">
                <Select
                    value={settings.permissionMode}
                    onValueChange={(permissionMode) =>
                        onUpdate({
                            permissionMode: permissionMode as RemoteAgentSettings["permissionMode"],
                        })
                    }>
                    <SelectTrigger>
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value="default">Inherit Claude Default</SelectItem>
                        <SelectItem value="manual">Manual</SelectItem>
                        <SelectItem value="acceptEdits">Accept Edits</SelectItem>
                        <SelectItem value="auto">Auto</SelectItem>
                        <SelectItem value="dontAsk">Don&apos;t Ask</SelectItem>
                        <SelectItem value="plan">Plan</SelectItem>
                        <SelectItem value="bypassPermissions">Bypass Permissions</SelectItem>
                    </SelectContent>
                </Select>
            </SettingRow>
            <SettingRow
                label="Status"
                hint={remoteAgent.running ? "Remote agent is running" : "Remote agent is stopped"}>
                <div className="flex items-center gap-2.5">
                    {remoteAgent.running && (
                        <span className="inline-block h-2 w-2 rounded-full bg-green-500" />
                    )}
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                            void (remoteAgent.running ? remoteAgent.stop() : remoteAgent.start())
                        }>
                        {remoteAgent.running ? "Stop" : "Start"}
                    </Button>
                </div>
            </SettingRow>
        </>
    );
}

export { RemoteSection };
