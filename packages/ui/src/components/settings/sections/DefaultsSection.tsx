import { PenIcon } from "@/components/pen-icons/PenIcon";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import {
    getShellDisplayName,
    getTerminalShellSummary,
    isConfiguredShellAvailable,
} from "@/lib/terminal-shells";
import {
    DEFAULT_TERMINAL_SHELL,
    ALL_AGENT_TYPES,
    ALL_MARKDOWN_WIDTHS,
    MARKDOWN_WIDTH_LABELS,
    AGENT_DISPLAY_NAMES,
    ALL_SESSION_MODES,
    SESSION_MODE_LABELS,
    type AgentType,
    type ShellInfo,
    type RuntimeInfo,
    type EditorInfo,
    type AppSettings,
    type AgentAvailability,
} from "@taskflow/shared";
import { isAgentAvailable } from "@/hooks/useAgentAvailability";
import { SettingRow } from "./SettingRow";

interface DefaultsSectionProps {
    settings: AppSettings;
    shells: ShellInfo[];
    systemShellPath: string | null;
    runtimes: RuntimeInfo[];
    systemEditors: EditorInfo[];
    agents: AgentAvailability[];
    onInternalEditor: (value: string) => void;
    onExternalEditor: (value: string) => void;
    onMarkdownWidth: (value: string) => void;
    onDefaultAgent: (value: string) => void;
    onDefaultSessionMode: (value: string) => void;
    onHideChatWorkDetails: (checked: boolean) => void;
    onChatFollowUpBehavior?: (value: string) => void;
    onToggleFavoriteAgent: (agent: AgentType, checked: boolean) => void;
    onDefaultShell: (value: string) => void;
    onDefaultRuntime: (value: string) => void;
}

function DefaultsSection({
    settings,
    shells,
    systemShellPath,
    runtimes,
    systemEditors,
    agents,
    onInternalEditor,
    onExternalEditor,
    onMarkdownWidth,
    onDefaultAgent,
    onDefaultSessionMode,
    onHideChatWorkDetails,
    onChatFollowUpBehavior,
    onToggleFavoriteAgent,
    onDefaultShell,
    onDefaultRuntime,
}: DefaultsSectionProps) {
    const configuredShellAvailable = isConfiguredShellAvailable(
        shells,
        settings.terminal.defaultShell,
    );

    return (
        <>
            <SettingRow
                label="Internal Editor"
                hint="Opens files when clicking paths in the terminal">
                <Select value={settings.editor.internalEditor} onValueChange={onInternalEditor}>
                    <SelectTrigger size="sm" className="w-[180px] text-[13px]">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value="monaco">Monaco</SelectItem>
                        {systemEditors
                            .filter((e) => e.type === "internal")
                            .map((e) => (
                                <SelectItem key={e.id} value={e.id}>
                                    {e.name}
                                </SelectItem>
                            ))}
                    </SelectContent>
                </Select>
            </SettingRow>
            <SettingRow
                label="External Editor"
                hint="Opens files when Cmd+clicking paths in the terminal">
                <Select value={settings.editor.externalEditor} onValueChange={onExternalEditor}>
                    <SelectTrigger size="sm" className="w-[180px] text-[13px]">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value="system">System Default</SelectItem>
                        {systemEditors
                            .filter((e) => e.type === "external")
                            .map((e) => (
                                <SelectItem key={e.id} value={e.id}>
                                    {e.name}
                                </SelectItem>
                            ))}
                    </SelectContent>
                </Select>
            </SettingRow>
            <SettingRow label="Markdown Width" hint="Reading measure for the markdown preview">
                <Select value={settings.editor.markdownWidth} onValueChange={onMarkdownWidth}>
                    <SelectTrigger size="sm" className="w-[180px] text-[13px]">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        {ALL_MARKDOWN_WIDTHS.map((width) => (
                            <SelectItem key={width} value={width}>
                                {MARKDOWN_WIDTH_LABELS[width]}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            </SettingRow>
            <SettingRow
                label="Default Agent"
                hint="Pre-selected for new tasks, titles, and commits">
                <Select value={settings.general.defaultAgent} onValueChange={onDefaultAgent}>
                    <SelectTrigger size="sm" className="w-[180px] text-[13px]">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        {ALL_AGENT_TYPES.map((agent) => {
                            const available = isAgentAvailable(agents, agent);
                            return (
                                <SelectItem key={agent} value={agent} disabled={!available}>
                                    {AGENT_DISPLAY_NAMES[agent]}
                                    {!available ? " (not installed)" : ""}
                                </SelectItem>
                            );
                        })}
                    </SelectContent>
                </Select>
            </SettingRow>
            <SettingRow
                label="Default Session Mode"
                hint="How new agent sessions launch by default. Agents without SDK support (such as Pi) always use CLI. Hold Shift when clicking an agent to override.">
                <Select
                    value={settings.general.defaultSessionMode}
                    onValueChange={onDefaultSessionMode}>
                    <SelectTrigger
                        id="default-session-mode"
                        size="sm"
                        className="w-[180px] text-[13px]">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        {ALL_SESSION_MODES.map((mode) => (
                            <SelectItem key={mode} value={mode}>
                                {SESSION_MODE_LABELS[mode]}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            </SettingRow>
            <SettingRow
                label="Hide agent work details"
                hint="In SDK chat, hide thinking steps, tool calls, and commands — only show when the agent is working, asks for input, or replies.">
                <Switch
                    id="chat-hide-work-details"
                    aria-label="Hide agent work details"
                    checked={settings.chat.hideWorkDetails}
                    onCheckedChange={onHideChatWorkDetails}
                />
            </SettingRow>
            <SettingRow
                label="Follow-up behavior"
                hint="Steer sends messages to the agent as soon as possible (falling back to Queue if unsupported). Use ⌘↵ / Ctrl+↵ to switch for a single message.">
                <Select
                    value={settings.chat.followUpBehavior}
                    onValueChange={(value) => onChatFollowUpBehavior?.(value)}>
                    <SelectTrigger
                        id="chat-follow-up-behavior"
                        aria-label="Follow-up behavior"
                        size="sm"
                        className="w-[180px] text-[13px]">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value="steer">Steer</SelectItem>
                        <SelectItem value="queue">Queue</SelectItem>
                    </SelectContent>
                </Select>
            </SettingRow>
            <div className="hover:bg-island-base flex flex-col gap-1 rounded-md transition-colors">
                <div className="flex items-center gap-1.5">
                    <div className="text-secondary-foreground text-[13px] font-medium">
                        Toolbar Agents
                    </div>
                    <Tooltip>
                        <TooltipTrigger>
                            <PenIcon
                                name="info"
                                className="text-muted-foreground h-3 w-3 shrink-0"
                            />
                        </TooltipTrigger>
                        <TooltipContent side="top">
                            Favorited agents appear as buttons in the workspace toolbar
                        </TooltipContent>
                    </Tooltip>
                </div>
                {ALL_AGENT_TYPES.map((agent) => {
                    const available = isAgentAvailable(agents, agent);
                    return (
                        <div key={agent} className="flex items-center justify-between py-0.5">
                            <Label
                                htmlFor={`toolbar-agent-${agent}`}
                                className="text-secondary-foreground cursor-pointer text-[13px] font-normal normal-case">
                                {AGENT_DISPLAY_NAMES[agent]}
                                {!available && (
                                    <span className="text-muted-foreground text-xs">
                                        {" (not installed)"}
                                    </span>
                                )}
                            </Label>
                            <Switch
                                id={`toolbar-agent-${agent}`}
                                checked={(
                                    settings.general.favoriteAgents ?? ALL_AGENT_TYPES
                                ).includes(agent)}
                                onCheckedChange={(checked) => onToggleFavoriteAgent(agent, checked)}
                            />
                        </div>
                    );
                })}
            </div>
            <SettingRow label="Default Shell" hint="Default shell for new terminal tabs">
                <Select
                    value={
                        configuredShellAvailable ? settings.terminal.defaultShell : "__missing__"
                    }
                    onValueChange={onDefaultShell}>
                    <SelectTrigger size="sm" className="w-[180px] text-[13px]">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value={DEFAULT_TERMINAL_SHELL}>
                            {getTerminalShellSummary(
                                shells,
                                systemShellPath,
                                DEFAULT_TERMINAL_SHELL,
                            )}
                        </SelectItem>
                        {shells.map((shell) => (
                            <SelectItem key={shell.path} value={shell.path}>
                                {getShellDisplayName(shell)}
                            </SelectItem>
                        ))}
                        {!configuredShellAvailable && (
                            <SelectItem value="__missing__" disabled>
                                {getTerminalShellSummary(
                                    shells,
                                    systemShellPath,
                                    settings.terminal.defaultShell,
                                )}
                            </SelectItem>
                        )}
                    </SelectContent>
                </Select>
            </SettingRow>
            <SettingRow label="Default Runtime" hint="Runtime for executing scripts and commands">
                <Select
                    value={
                        runtimes.some((r) => r.name === settings.general.defaultRuntime)
                            ? settings.general.defaultRuntime
                            : "__missing__"
                    }
                    onValueChange={onDefaultRuntime}>
                    <SelectTrigger size="sm" className="w-[180px] text-[13px]">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        {runtimes.length === 0 && (
                            <SelectItem value="__none__" disabled>
                                No runtimes detected
                            </SelectItem>
                        )}
                        {runtimes.map((rt) => (
                            <SelectItem key={rt.name} value={rt.name}>
                                {rt.name} ({rt.version})
                            </SelectItem>
                        ))}
                        {runtimes.length > 0 &&
                            !runtimes.some((r) => r.name === settings.general.defaultRuntime) && (
                                <SelectItem value="__missing__" disabled>
                                    {settings.general.defaultRuntime} (not found)
                                </SelectItem>
                            )}
                    </SelectContent>
                </Select>
            </SettingRow>
        </>
    );
}

export { DefaultsSection };
