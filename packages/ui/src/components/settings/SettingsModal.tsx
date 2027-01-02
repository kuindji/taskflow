import { useCallback, useEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useUIStore } from "@/stores/ui-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useBackendStore } from "@/stores/backend-store";
import { sendRequest } from "@/lib/connection-registry";
import { changeDataDir } from "@/lib/data-dir-change";
import { useIsLocalBackend } from "@/hooks/useIsLocalBackend";

const REMOTE_DATA_DIR_HINT =
    "Primary is another machine: its data folder can only be changed on that machine.";
import {
    MSG,
    ALL_AGENT_TYPES,
    isAgentType,
    isSessionMode,
    isVersionAtLeast,
    type AgentAccount,
    type AgentType,
    type ShellInfo,
    type ShellListResponse,
    type RuntimeInfo,
    type RuntimeListResponse,
    type ClaudeSettings,
    type CodexSettings,
    type PiThinkingLevel,
    type KimiPermissionMode,
    type AntigravityEffortLevel,
    type AntigravityMode,
    type EditorInfo,
    type MarkdownWidth,
    type SystemInfoResponse,
} from "@taskflow/shared";
import {
    AlertDialog,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { confirm } from "@/stores/dialog-store";
import { useAgentAvailability, isAgentAvailable } from "@/hooks/useAgentAvailability";
import { useRemoteAgentStatus } from "@/hooks/useRemoteAgentStatus";
import { GeneralSection } from "./sections/GeneralSection";
import { DefaultsSection } from "./sections/DefaultsSection";
import { CodexSection } from "./sections/CodexSection";
import { AgentAccountsSection } from "./sections/AgentAccountsSection";
import { OpenCodeSection } from "./sections/OpenCodeSection";
import { PiSection } from "./sections/PiSection";
import { KimiSection } from "./sections/KimiSection";
import { AntigravitySection } from "./sections/AntigravitySection";
import { ClaudeOptions } from "@/components/shared/ClaudeOptions";
import { AutoCompactRow } from "./sections/AutoCompactRow";
import { SettingRow } from "./sections/SettingRow";
import { ClaudeSdkRow } from "./sections/ClaudeSdkRow";
import { RemoteSection } from "./sections/RemoteSection";
import { MobileAccessSection } from "./sections/MobileAccessSection";

type SectionKey =
    | "general"
    | "defaults"
    | "claude"
    | "codex"
    | "opencode"
    | "pi"
    | "kimi"
    | "antigravity"
    | "remote-agent"
    | "mobile-access";

function SettingsModal() {
    const open = useUIStore((s) => s.settingsOpen);
    const toggleSettings = useUIStore((s) => s.toggleSettings);
    const settings = useSettingsStore((s) => s.settings);
    const updateSettings = useSettingsStore((s) => s.updateSettings);
    const dataDirInfo = useSettingsStore((s) => s.dataDirInfo);
    const fetchDataDir = useSettingsStore((s) => s.fetchDataDir);
    const [shells, setShells] = useState<ShellInfo[]>([]);
    const [systemShellPath, setSystemShellPath] = useState<string | null>(null);
    const [runtimes, setRuntimes] = useState<RuntimeInfo[]>([]);
    const [systemEditors, setSystemEditors] = useState<EditorInfo[]>([]);
    const [systemHostname, setSystemHostname] = useState("");
    const [section, setSection] = useState<SectionKey>("general");
    // Settings are primary's, so its installed agents decide what is offered.
    const primaryId = useBackendStore((s) => s.primaryId);
    const agents = useAgentAvailability(primaryId);
    const claudeAvailable = isAgentAvailable(agents, "claude");
    const claudeVersion = agents.find((agent) => agent.type === "claude")?.version;
    const supportsClaudeUltracode = !claudeVersion || isVersionAtLeast(claudeVersion, [2, 1, 203]);
    const remoteAgent = useRemoteAgentStatus(primaryId);
    // The data folder is picked with this machine's native dialog, so only a
    // local primary can take the path it returns.
    const primaryIsLocal = useIsLocalBackend(primaryId);
    const [migrating, setMigrating] = useState(false);
    const [migrationError, setMigrationError] = useState<string | null>(null);
    const [conflictPath, setConflictPath] = useState<string | null>(null);
    const migrationErrorTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

    useEffect(() => {
        if (!open) return;

        let cancelled = false;
        void fetchDataDir().catch(() => {});
        if (!primaryId) return;

        sendRequest<ShellListResponse>(primaryId, MSG.SHELLS_LIST, {}).then(
            (response) => {
                if (cancelled) return;
                setShells(response.shells);
                setSystemShellPath(response.systemShellPath);
            },
            () => {
                if (cancelled) return;
                setShells([]);
                setSystemShellPath(null);
            },
        );

        sendRequest<RuntimeListResponse>(primaryId, MSG.RUNTIMES_LIST, {}).then(
            (response) => {
                if (cancelled) return;
                setRuntimes(response.runtimes);
            },
            () => {
                if (cancelled) return;
                setRuntimes([]);
            },
        );

        sendRequest<SystemInfoResponse>(primaryId, MSG.SYSTEM_INFO, {}).then(
            (info) => {
                if (cancelled) return;
                setSystemEditors(info.editors);
                setSystemHostname(info.hostname);
            },
            () => {},
        );

        return () => {
            cancelled = true;
        };
    }, [open, fetchDataDir, primaryId]);

    const handleOpenChange = useCallback(
        (value: boolean) => {
            if (!value) toggleSettings();
        },
        [toggleSettings],
    );

    // --- General section handlers ---

    const showMigrationError = useCallback((message: string) => {
        setMigrationError(message);
        clearTimeout(migrationErrorTimer.current);
        migrationErrorTimer.current = setTimeout(() => setMigrationError(null), 5000);
    }, []);

    const confirmDataDirChange = useCallback(
        async (nextPath: string, action: "change" | "reset") => {
            const currentPath = dataDirInfo?.dataDir;
            if (!currentPath) return false;

            const confirmed = await confirm({
                title: action === "reset" ? "Reset Data Folder?" : "Change Data Folder?",
                description: `Taskflow will move your projects, tasks, flows, schedules and session data from "${currentPath}" to ${action === "reset" ? `the default folder at "${nextPath}"` : `"${nextPath}"`}, then restart. Close running sessions and stop running flows first. Config files will remain in ~/.config/taskflow. If the destination already contains Taskflow data, you'll be asked how to proceed.`,
                confirmLabel: action === "reset" ? "Reset Folder" : "Move Data",
                cancelLabel: "Cancel",
            });

            return confirmed;
        },
        [dataDirInfo?.dataDir],
    );

    const applyDataDir = useCallback(
        async (path: string, failure: string, mode?: "overwrite" | "adopt") => {
            setMigrating(true);
            setMigrationError(null);
            try {
                const result = await changeDataDir(path, mode);
                if (result?.conflict) setConflictPath(path);
            } catch (err) {
                showMigrationError(err instanceof Error ? err.message : failure);
            } finally {
                setMigrating(false);
            }
        },
        [showMigrationError],
    );

    const handleChangeDataDir = useCallback(async () => {
        if (!primaryIsLocal) return;
        const selected = await window.taskflow?.selectProjectDirectory();
        if (!selected) return;
        if (selected === dataDirInfo?.dataDir) return;
        const confirmed = await confirmDataDirChange(selected, "change");
        if (confirmed) await applyDataDir(selected, "Failed to change data folder");
    }, [applyDataDir, confirmDataDirChange, dataDirInfo?.dataDir, primaryIsLocal]);

    const handleResetDataDir = useCallback(async () => {
        if (!dataDirInfo?.baseDir) return;
        const confirmed = await confirmDataDirChange(dataDirInfo.baseDir, "reset");
        if (confirmed) await applyDataDir(dataDirInfo.baseDir, "Failed to reset data folder");
    }, [applyDataDir, confirmDataDirChange, dataDirInfo]);

    const handleConflictChoice = useCallback(
        async (mode: "overwrite" | "adopt") => {
            if (!conflictPath) return;
            setConflictPath(null);
            await applyDataDir(conflictPath, "Failed to change data folder", mode);
        },
        [applyDataDir, conflictPath],
    );

    // --- Defaults section handlers ---

    const handleDefaultShell = useCallback(
        (defaultShell: string) => {
            void updateSettings({ terminal: { defaultShell } });
        },
        [updateSettings],
    );

    const handleExternalEditor = useCallback(
        (value: string) => updateSettings({ editor: { externalEditor: value } }),
        [updateSettings],
    );

    const handleInternalEditor = useCallback(
        (value: string) => updateSettings({ editor: { internalEditor: value } }),
        [updateSettings],
    );

    const handleMarkdownWidth = useCallback(
        (value: string) => updateSettings({ editor: { markdownWidth: value as MarkdownWidth } }),
        [updateSettings],
    );

    const handleDefaultAgent = useCallback(
        (value: string) => {
            if (isAgentType(value)) {
                void updateSettings({ general: { defaultAgent: value } });
            }
        },
        [updateSettings],
    );

    const handleToggleFavoriteAgent = useCallback(
        (agent: AgentType, checked: boolean) => {
            const current = settings?.general.favoriteAgents ?? ALL_AGENT_TYPES;
            const next = checked
                ? current.includes(agent)
                    ? current
                    : [...current, agent]
                : current.filter((a) => a !== agent);
            void updateSettings({ general: { favoriteAgents: next } });
        },
        [settings?.general.favoriteAgents, updateSettings],
    );

    const handleDefaultSessionMode = useCallback(
        (value: string) => {
            if (isSessionMode(value)) {
                void updateSettings({ general: { defaultSessionMode: value } });
            }
        },
        [updateSettings],
    );

    const handleHideChatWorkDetails = useCallback(
        (hideWorkDetails: boolean) => {
            void updateSettings({ chat: { hideWorkDetails } });
        },
        [updateSettings],
    );

    const handleChatFollowUpBehavior = useCallback(
        (value: string) => {
            if (value === "queue" || value === "steer") {
                void updateSettings({ chat: { followUpBehavior: value } });
            }
        },
        [updateSettings],
    );

    const handleDefaultRuntime = useCallback(
        (defaultRuntime: string) => {
            void updateSettings({ general: { defaultRuntime } });
        },
        [updateSettings],
    );

    const handleConfirmBeforeExit = useCallback(
        (confirmBeforeExit: boolean) => {
            void updateSettings({ general: { confirmBeforeExit } });
        },
        [updateSettings],
    );

    const handleDiscoverable = useCallback(
        (discoverable: boolean) => {
            void updateSettings({ network: { discoverable } });
        },
        [updateSettings],
    );

    const handleDisplayName = useCallback(
        (displayName: string) => {
            void updateSettings({ network: { displayName } });
        },
        [updateSettings],
    );

    // --- Agent section handlers ---

    const handleClaudeModel = useCallback(
        (defaultModel: string) => {
            void updateSettings({ claude: { defaultModel } });
        },
        [updateSettings],
    );

    const handleClaudeEffort = useCallback(
        (defaultEffort: string) => {
            void updateSettings({
                claude: { defaultEffort: defaultEffort as ClaudeSettings["defaultEffort"] },
            });
        },
        [updateSettings],
    );

    const handleClaudePermissionMode = useCallback(
        (permissionMode: string) => {
            void updateSettings({
                claude: { permissionMode: permissionMode as ClaudeSettings["permissionMode"] },
            });
        },
        [updateSettings],
    );

    const handleUseBuiltInClaudeSdk = useCallback(
        (useBuiltInSdk: boolean) => {
            void updateSettings({ claude: { useBuiltInSdk } });
        },
        [updateSettings],
    );

    const handleNeverAskInBypass = useCallback(
        (neverAskInBypass: boolean) => {
            void updateSettings({ claude: { neverAskInBypass } });
        },
        [updateSettings],
    );

    const handleClaudeAutoCompact = useCallback(
        (autoCompactTokens: number | null) => {
            void updateSettings({ claude: { autoCompactTokens } });
        },
        [updateSettings],
    );

    const handleCodexAutoCompact = useCallback(
        (autoCompactTokens: number | null) => {
            void updateSettings({ codex: { autoCompactTokens } });
        },
        [updateSettings],
    );

    const handleClaudeAccounts = useCallback(
        (patch: { accounts?: AgentAccount[]; defaultAccount?: string }) =>
            updateSettings({ claude: patch }),
        [updateSettings],
    );

    const handleCodexAccounts = useCallback(
        (patch: { accounts?: AgentAccount[]; defaultAccount?: string }) =>
            updateSettings({ codex: patch }),
        [updateSettings],
    );

    const handleCodexDangerouslyBypass = useCallback(
        (dangerouslyBypassApprovalsAndSandbox: boolean) => {
            void updateSettings({ codex: { dangerouslyBypassApprovalsAndSandbox } });
        },
        [updateSettings],
    );

    const handleCodexReasoningEffort = useCallback(
        (defaultReasoningEffort: CodexSettings["defaultReasoningEffort"]) => {
            void updateSettings({ codex: { defaultReasoningEffort } });
        },
        [updateSettings],
    );

    const handleCodexSandbox = useCallback(
        (sandbox: CodexSettings["sandbox"]) => {
            void updateSettings({ codex: { sandbox } });
        },
        [updateSettings],
    );

    const handleCodexApprovalPolicy = useCallback(
        (approvalPolicy: CodexSettings["approvalPolicy"]) => {
            void updateSettings({ codex: { approvalPolicy } });
        },
        [updateSettings],
    );

    const handleCodexModel = useCallback(
        (defaultModel: string) => {
            void updateSettings({ codex: { defaultModel } });
        },
        [updateSettings],
    );

    const handleOpencodeModel = useCallback(
        (defaultModel: string) => {
            void updateSettings({ opencode: { defaultModel } });
        },
        [updateSettings],
    );

    const handleOpencodeAutoApprove = useCallback(
        (autoApprove: boolean) => {
            void updateSettings({ opencode: { autoApprove } });
        },
        [updateSettings],
    );

    const handlePiModel = useCallback(
        (defaultModel: string) => {
            void updateSettings({ pi: { defaultModel } });
        },
        [updateSettings],
    );

    const handlePiThinking = useCallback(
        (thinking: PiThinkingLevel) => {
            void updateSettings({ pi: { thinking } });
        },
        [updateSettings],
    );

    const handlePiTools = useCallback(
        (tools: string) => {
            void updateSettings({ pi: { tools } });
        },
        [updateSettings],
    );

    const handleKimiModel = useCallback(
        (defaultModel: string) => {
            void updateSettings({ kimi: { defaultModel } });
        },
        [updateSettings],
    );

    const handleKimiPermissionMode = useCallback(
        (permissionMode: KimiPermissionMode) => {
            void updateSettings({ kimi: { permissionMode } });
        },
        [updateSettings],
    );

    const handleAntigravityModel = useCallback(
        (defaultModel: string) => {
            void updateSettings({ antigravity: { defaultModel } });
        },
        [updateSettings],
    );

    const handleAntigravityEffort = useCallback(
        (defaultEffort: AntigravityEffortLevel | "default") => {
            void updateSettings({ antigravity: { defaultEffort } });
        },
        [updateSettings],
    );

    const handleAntigravityMode = useCallback(
        (mode: AntigravityMode) => {
            void updateSettings({ antigravity: { mode } });
        },
        [updateSettings],
    );

    const handleAntigravitySandbox = useCallback(
        (sandbox: boolean) => {
            void updateSettings({ antigravity: { sandbox } });
        },
        [updateSettings],
    );

    const handleAntigravitySkipPermissions = useCallback(
        (dangerouslySkipPermissions: boolean) => {
            void updateSettings({ antigravity: { dangerouslySkipPermissions } });
        },
        [updateSettings],
    );

    const handleAntigravityRemoteControl = useCallback(
        (remoteControl: boolean) => {
            void updateSettings({ antigravity: { remoteControl } });
        },
        [updateSettings],
    );

    // --- Remote section handler ---

    const handleRemoteUpdate = useCallback(
        (partial: Partial<{ autoStart: boolean; appName: string; headless: boolean }>) => {
            void updateSettings({ remoteAgent: partial });
        },
        [updateSettings],
    );

    const handleMobileAccessUpdate = useCallback(
        (partial: Partial<{ enabled: boolean; tailscalePort: number }>) => {
            void updateSettings({ mobileAccess: partial });
        },
        [updateSettings],
    );

    useEffect(() => {
        if (!primaryIsLocal && section === "mobile-access") {
            setSection("general");
        }
    }, [primaryIsLocal, section]);

    if (!settings) return null;

    const navItems: { key: SectionKey; label: string }[] = [
        { key: "general", label: "General" },
        { key: "defaults", label: "Defaults" },
        { key: "claude", label: "Claude" },
        { key: "codex", label: "Codex" },
        { key: "opencode", label: "OpenCode" },
        { key: "pi", label: "Pi" },
        { key: "kimi", label: "Kimi" },
        { key: "antigravity", label: "Antigravity" },
        ...(claudeAvailable ? [{ key: "remote-agent" as const, label: "Remote Agent" }] : []),
        ...(primaryIsLocal ? [{ key: "mobile-access" as const, label: "Mobile Access" }] : []),
    ];

    return (
        <Dialog open={open} onOpenChange={handleOpenChange}>
            <DialogContent
                compact
                className="bg-dialog-shell border-foreground/11 flex max-h-[min(32rem,calc(100vh-2rem))] w-[min(40rem,calc(100vw-2rem))] max-w-[calc(100vw-2rem)] flex-col gap-0 overflow-hidden rounded-xl p-1.5 sm:max-w-3xl"
                aria-describedby={undefined}>
                <DialogHeader className="px-2 py-2">
                    <DialogTitle className="text-[15px]">Settings</DialogTitle>
                </DialogHeader>

                <div className="flex h-[400px] min-h-0 gap-1.5">
                    {/* Sidebar */}
                    <nav className="bg-card w-[148px] shrink-0 overflow-y-auto rounded-[10px] p-1.5">
                        {navItems.map((item) => (
                            <button
                                key={item.key}
                                className={`mb-px block w-full rounded-md px-3 py-[7px] text-left text-[13px] transition-colors ${
                                    section === item.key
                                        ? "bg-muted text-foreground font-medium"
                                        : "text-muted-foreground hover:text-secondary-foreground hover:bg-muted/50"
                                }`}
                                onClick={() => setSection(item.key)}>
                                {item.label}
                            </button>
                        ))}
                    </nav>

                    {/* Content */}
                    <div className="bg-background h-full min-h-0 min-w-0 flex-1 overflow-hidden rounded-[10px]">
                        {section === "general" && (
                            <GeneralSection
                                dataDirInfo={dataDirInfo}
                                migrating={migrating}
                                migrationError={migrationError}
                                dataDirDisabledReason={primaryIsLocal ? null : REMOTE_DATA_DIR_HINT}
                                showAccessToken={primaryIsLocal}
                                confirmBeforeExit={settings.general.confirmBeforeExit}
                                discoverable={settings.network.discoverable}
                                displayName={settings.network.displayName}
                                hostname={systemHostname}
                                onChangeDataDir={() => void handleChangeDataDir()}
                                onResetDataDir={() => void handleResetDataDir()}
                                onConfirmBeforeExitChange={handleConfirmBeforeExit}
                                onDiscoverableChange={handleDiscoverable}
                                onDisplayNameChange={handleDisplayName}
                            />
                        )}

                        {section === "defaults" && (
                            <div className="flex h-full flex-col gap-3 overflow-y-auto p-3">
                                <DefaultsSection
                                    settings={settings}
                                    shells={shells}
                                    systemShellPath={systemShellPath}
                                    runtimes={runtimes}
                                    systemEditors={systemEditors}
                                    agents={agents}
                                    onInternalEditor={handleInternalEditor}
                                    onExternalEditor={handleExternalEditor}
                                    onMarkdownWidth={handleMarkdownWidth}
                                    onDefaultAgent={handleDefaultAgent}
                                    onDefaultSessionMode={handleDefaultSessionMode}
                                    onHideChatWorkDetails={handleHideChatWorkDetails}
                                    onChatFollowUpBehavior={handleChatFollowUpBehavior}
                                    onToggleFavoriteAgent={handleToggleFavoriteAgent}
                                    onDefaultShell={handleDefaultShell}
                                    onDefaultRuntime={handleDefaultRuntime}
                                />
                            </div>
                        )}

                        {section === "claude" && (
                            <div className="flex h-full flex-col gap-3 overflow-y-auto p-3">
                                <ClaudeOptions
                                    mode="defaults"
                                    modelValue={settings.claude.defaultModel}
                                    effortValue={settings.claude.defaultEffort}
                                    permissionMode={settings.claude.permissionMode}
                                    supportsUltracode={supportsClaudeUltracode}
                                    onModelChange={handleClaudeModel}
                                    onEffortChange={handleClaudeEffort}
                                    onPermissionModeChange={handleClaudePermissionMode}
                                />
                                <SettingRow
                                    label="Never ask in bypass mode"
                                    hint="SDK chats in bypass mode run the commands and file changes Claude still asks about, such as deletions it can't check. Plans, questions, connectors and your own ask rules still ask.">
                                    <Switch
                                        aria-label="Never ask in bypass mode"
                                        checked={settings.claude.neverAskInBypass}
                                        onCheckedChange={handleNeverAskInBypass}
                                    />
                                </SettingRow>
                                <AutoCompactRow
                                    agent="claude"
                                    value={settings.claude.autoCompactTokens}
                                    onChange={handleClaudeAutoCompact}
                                />
                                <ClaudeSdkRow
                                    backendId={primaryId}
                                    value={settings.claude.useBuiltInSdk}
                                    onChange={handleUseBuiltInClaudeSdk}
                                />
                                <AgentAccountsSection
                                    agent="claude"
                                    backendId={primaryId}
                                    accounts={settings.claude.accounts}
                                    defaultAccount={settings.claude.defaultAccount}
                                    onUpdate={handleClaudeAccounts}
                                />
                            </div>
                        )}

                        {section === "codex" && (
                            <div className="flex h-full flex-col gap-3 overflow-y-auto p-3">
                                <CodexSection
                                    defaultAccount={settings.codex.defaultAccount}
                                    discoveryKey={JSON.stringify([
                                        settings.codex.accounts,
                                        settings.codex.defaultAccount,
                                    ])}
                                    defaultModel={settings.codex.defaultModel}
                                    defaultReasoningEffort={settings.codex.defaultReasoningEffort}
                                    sandbox={settings.codex.sandbox}
                                    approvalPolicy={settings.codex.approvalPolicy}
                                    dangerouslyBypassApprovalsAndSandbox={
                                        settings.codex.dangerouslyBypassApprovalsAndSandbox
                                    }
                                    onModelChange={handleCodexModel}
                                    onReasoningEffortChange={handleCodexReasoningEffort}
                                    onSandboxChange={handleCodexSandbox}
                                    onApprovalPolicyChange={handleCodexApprovalPolicy}
                                    onDangerouslyBypassApprovalsAndSandboxChange={
                                        handleCodexDangerouslyBypass
                                    }
                                />
                                <AutoCompactRow
                                    agent="codex"
                                    value={settings.codex.autoCompactTokens}
                                    onChange={handleCodexAutoCompact}
                                />
                                <AgentAccountsSection
                                    agent="codex"
                                    backendId={primaryId}
                                    accounts={settings.codex.accounts}
                                    defaultAccount={settings.codex.defaultAccount}
                                    onUpdate={handleCodexAccounts}
                                />
                            </div>
                        )}

                        {section === "opencode" && (
                            <div className="flex h-full flex-col gap-3 overflow-y-auto p-3">
                                <OpenCodeSection
                                    defaultModel={settings.opencode.defaultModel}
                                    autoApprove={settings.opencode.autoApprove}
                                    onModelChange={handleOpencodeModel}
                                    onAutoApproveChange={handleOpencodeAutoApprove}
                                />
                            </div>
                        )}

                        {section === "pi" && (
                            <div className="flex h-full flex-col gap-3 overflow-y-auto p-3">
                                <PiSection
                                    defaultModel={settings.pi.defaultModel}
                                    thinking={settings.pi.thinking}
                                    tools={settings.pi.tools}
                                    onModelChange={handlePiModel}
                                    onThinkingChange={handlePiThinking}
                                    onToolsChange={handlePiTools}
                                />
                            </div>
                        )}

                        {section === "kimi" && (
                            <div className="flex h-full flex-col gap-3 overflow-y-auto p-3">
                                <KimiSection
                                    defaultModel={settings.kimi.defaultModel}
                                    permissionMode={settings.kimi.permissionMode}
                                    onModelChange={handleKimiModel}
                                    onPermissionModeChange={handleKimiPermissionMode}
                                />
                            </div>
                        )}

                        {section === "antigravity" && (
                            <div className="flex h-full flex-col gap-3 overflow-y-auto p-3">
                                <AntigravitySection
                                    defaultModel={settings.antigravity.defaultModel}
                                    defaultEffort={settings.antigravity.defaultEffort}
                                    mode={settings.antigravity.mode}
                                    sandbox={settings.antigravity.sandbox}
                                    dangerouslySkipPermissions={
                                        settings.antigravity.dangerouslySkipPermissions
                                    }
                                    remoteControl={settings.antigravity.remoteControl}
                                    onModelChange={handleAntigravityModel}
                                    onEffortChange={handleAntigravityEffort}
                                    onModeChange={handleAntigravityMode}
                                    onSandboxChange={handleAntigravitySandbox}
                                    onDangerouslySkipPermissionsChange={
                                        handleAntigravitySkipPermissions
                                    }
                                    onRemoteControlChange={handleAntigravityRemoteControl}
                                />
                            </div>
                        )}

                        {section === "remote-agent" && (
                            <div className="flex h-full flex-col gap-3 overflow-y-auto p-3">
                                <RemoteSection
                                    settings={settings.remoteAgent}
                                    remoteAgent={remoteAgent}
                                    onUpdate={handleRemoteUpdate}
                                />
                            </div>
                        )}

                        {section === "mobile-access" && primaryIsLocal && (
                            <div className="flex h-full flex-col gap-3 overflow-y-auto p-3">
                                <MobileAccessSection
                                    backendId={primaryId}
                                    settings={settings.mobileAccess}
                                    onUpdate={handleMobileAccessUpdate}
                                />
                            </div>
                        )}
                    </div>
                </div>
            </DialogContent>
            <AlertDialog
                open={conflictPath !== null}
                onOpenChange={(open) => {
                    if (!open) setConflictPath(null);
                }}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>Existing Data Found</AlertDialogTitle>
                        <AlertDialogDescription>
                            The selected folder already contains Taskflow data. Overwrite replaces
                            it with your current data; Use Existing switches to it and leaves your
                            current data where it is. Either way Taskflow restarts.
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <Button variant="secondary" size="sm" onClick={() => setConflictPath(null)}>
                            Cancel
                        </Button>
                        <Button
                            variant="destructive"
                            size="sm"
                            onClick={() => void handleConflictChoice("overwrite")}>
                            Overwrite
                        </Button>
                        <Button size="sm" onClick={() => void handleConflictChoice("adopt")}>
                            Use Existing
                        </Button>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </Dialog>
    );
}

export { SettingsModal };
