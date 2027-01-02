import { useEffect, useRef, useState } from "react";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { DISCOVERY_MAX_DISPLAY_NAME } from "@taskflow/shared";
import { Button } from "@/components/ui/button";
import { SettingInput } from "@/components/settings/SettingInput";
import { Switch } from "@/components/ui/switch";
import { TruncatedText } from "@/components/ui/truncated-text";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import { AccessTokenRow } from "./AccessTokenRow";
import { OpenAtLoginRow } from "./OpenAtLoginRow";
import { SettingRow } from "./SettingRow";

interface DataDirInfo {
    dataDir: string;
    baseDir: string;
    isDefault: boolean;
    conflict?: boolean;
}

interface GeneralSectionProps {
    dataDirInfo: DataDirInfo | null;
    migrating: boolean;
    migrationError: string | null;
    /** Why the data folder cannot be changed from here; null when it can. */
    dataDirDisabledReason: string | null;
    /** This machine's own token: only offered while these are this machine's settings. */
    showAccessToken: boolean;
    confirmBeforeExit: boolean;
    discoverable: boolean;
    displayName: string;
    hostname: string;
    onChangeDataDir: () => void;
    onResetDataDir: () => void;
    onConfirmBeforeExitChange: (value: boolean) => void;
    onDiscoverableChange: (value: boolean) => void;
    onDisplayNameChange: (value: string) => void;
}

function GeneralSection({
    dataDirInfo,
    migrating,
    migrationError,
    dataDirDisabledReason,
    showAccessToken,
    confirmBeforeExit,
    discoverable,
    displayName,
    hostname,
    onChangeDataDir,
    onResetDataDir,
    onConfirmBeforeExitChange,
    onDiscoverableChange,
    onDisplayNameChange,
}: GeneralSectionProps) {
    const [displayNameDraft, setDisplayNameDraft] = useState(displayName);
    const displayNameDraftRef = useRef(displayNameDraft);
    const savedDisplayNameRef = useRef(displayName);
    const onDisplayNameChangeRef = useRef(onDisplayNameChange);

    useEffect(() => {
        displayNameDraftRef.current = displayNameDraft;
        savedDisplayNameRef.current = displayName;
        onDisplayNameChangeRef.current = onDisplayNameChange;
    }, [displayNameDraft, displayName, onDisplayNameChange]);

    useEffect(() => {
        setDisplayNameDraft(displayName);
    }, [displayName]);

    useEffect(() => {
        return () => {
            if (displayNameDraftRef.current !== savedDisplayNameRef.current) {
                onDisplayNameChangeRef.current(displayNameDraftRef.current);
            }
        };
    }, []);

    const commitDisplayName = () => {
        if (displayNameDraft !== displayName) {
            onDisplayNameChange(displayNameDraft);
        }
    };

    return (
        <div className="flex h-full flex-col gap-3 overflow-y-auto p-3">
            <div className="hover:bg-island-base flex flex-col gap-3 rounded-md px-3 py-3 transition-colors">
                <div className="flex items-center gap-1.5">
                    <div className="text-secondary-foreground text-[13px] font-medium">
                        Data Folder
                    </div>
                    <Tooltip>
                        <TooltipTrigger>
                            <PenIcon
                                name="info"
                                className="text-muted-foreground h-3 w-3 shrink-0"
                            />
                        </TooltipTrigger>
                        <TooltipContent side="top">
                            Location where projects, tasks, and session data are stored
                        </TooltipContent>
                    </Tooltip>
                </div>
                <TruncatedText
                    as="code"
                    tooltip
                    tooltipSide="bottom"
                    className="bg-card border-border text-muted-foreground flex h-7 w-full max-w-110 min-w-0 items-center overflow-x-auto rounded-md border px-2.5 font-mono text-xs"
                    tooltipContent={dataDirInfo?.dataDir ?? "Loading..."}>
                    {dataDirInfo?.dataDir ?? "Loading..."}
                </TruncatedText>
                {/* A disabled button takes no pointer events, so the wrapper carries the tooltip. */}
                <div className="flex flex-wrap gap-1.5" title={dataDirDisabledReason ?? undefined}>
                    <Button
                        variant="outline"
                        size="sm"
                        disabled={migrating || dataDirDisabledReason !== null}
                        onClick={onChangeDataDir}>
                        {migrating ? "Moving..." : "Change..."}
                    </Button>
                    {dataDirInfo && !dataDirInfo.isDefault && (
                        <Button
                            variant="outline"
                            size="sm"
                            disabled={migrating || dataDirDisabledReason !== null}
                            onClick={onResetDataDir}>
                            Reset
                        </Button>
                    )}
                </div>
                {dataDirDisabledReason && (
                    <p className="text-muted-foreground text-xxs">{dataDirDisabledReason}</p>
                )}
                {migrationError && <p className="text-destructive text-xs">{migrationError}</p>}
                {dataDirInfo && !dataDirInfo.isDefault && (
                    <p className="text-muted-foreground text-xxs">
                        Using custom location. Config files remain in ~/.config/taskflow.
                    </p>
                )}
            </div>

            <OpenAtLoginRow />

            <SettingRow
                label="Ask before exit"
                hint="Show a confirmation prompt when quitting Taskflow."
                className="px-3 py-2">
                <Switch
                    id="confirm-before-exit"
                    checked={confirmBeforeExit}
                    onCheckedChange={onConfirmBeforeExitChange}
                />
            </SettingRow>

            <SettingRow
                label="Discoverable on this network"
                hint="Let other machines running Taskflow find this backend."
                className="px-3 py-2">
                <Switch
                    id="network-discoverable"
                    checked={discoverable}
                    onCheckedChange={onDiscoverableChange}
                />
            </SettingRow>

            {showAccessToken && <AccessTokenRow />}
            <SettingRow
                label="Name on the network"
                hint="How this machine appears in other clients' backend menu. Blank uses the hostname."
                className="px-3 py-2">
                <SettingInput
                    id="network-display-name"
                    value={displayNameDraft}
                    placeholder={hostname}
                    // Not cosmetic: past this length the announcement is
                    // dropped unparsed by every listener, so this machine
                    // quietly stops appearing in other clients' menus. The
                    // advertiser clamps too, for names that got in by other
                    // routes.
                    maxLength={DISCOVERY_MAX_DISPLAY_NAME}
                    onChange={(event) => setDisplayNameDraft(event.target.value)}
                    onBlur={commitDisplayName}
                    onKeyDown={(event) => {
                        if (event.key === "Enter") {
                            commitDisplayName();
                            event.currentTarget.blur();
                        }
                    }}
                />
            </SettingRow>
        </div>
    );
}

export { GeneralSection };
