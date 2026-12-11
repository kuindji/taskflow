import type { ComponentType, ReactNode } from "react";
import { AGENT_DISPLAY_NAMES, type AgentLaunchOptions, type AgentType } from "@taskflow/shared";
import { useMenuClose } from "@/components/ui/menu-shared";
import { AgentOptionsPanel } from "@/components/workspace/AgentOptionsPanel";
import { AGENT_META } from "@/components/workspace/tab-constants";

interface AgentOptionMenuComponents {
    Sub: ComponentType<{ children: ReactNode }>;
    SubTrigger: ComponentType<{
        children: ReactNode;
        disabled?: boolean;
        className?: string;
        onActivate?: () => void;
    }>;
    SubContent: ComponentType<{
        children: ReactNode;
        className?: string;
        interactive?: boolean;
    }>;
    Item: ComponentType<{
        children: ReactNode;
        disabled?: boolean;
        onSelect?: () => void;
        className?: string;
    }>;
}

interface AgentOptionsSubItemProps {
    agentType: AgentType;
    available: boolean;
    online: boolean;
    badge?: string;
    contextLabel?: string;
    backendId?: string;
    projectId?: string;
    initialOptions?: AgentLaunchOptions;
    components: AgentOptionMenuComponents;
    onRunDefault: () => void;
    onRunWithOptions: (options: AgentLaunchOptions) => void;
}

function AgentOptionsSubItem({
    agentType,
    available,
    online,
    badge,
    contextLabel,
    backendId,
    projectId,
    initialOptions,
    components,
    onRunDefault,
    onRunWithOptions,
}: AgentOptionsSubItemProps) {
    const { Sub, SubTrigger, SubContent, Item } = components;
    const closeMenu = useMenuClose();
    const meta = AGENT_META[agentType];
    const Icon = meta.icon;
    const label = AGENT_DISPLAY_NAMES[agentType];
    const enabled = available && online;

    if (!enabled) {
        return (
            <Item disabled>
                <Icon className="h-4 w-4" />
                <span>{label}</span>
                <span className="text-muted-foreground ml-auto text-xs">
                    {!available ? "not installed" : "offline"}
                </span>
            </Item>
        );
    }

    return (
        <Sub>
            <SubTrigger onActivate={onRunDefault}>
                <Icon className="h-4 w-4" />
                <span className="min-w-0 flex-1 truncate">{label}</span>
                {badge && (
                    <span className="text-muted-foreground group-focus:text-accent-foreground/75 shrink-0 text-xs">
                        {badge}
                    </span>
                )}
            </SubTrigger>
            <SubContent interactive className="w-[400px] max-w-[calc(100vw-2rem)] p-3">
                <div className="border-border mb-2.5 flex items-center gap-2 border-b pb-2">
                    <Icon className={`h-4 w-4 shrink-0 ${meta.colorClass}`} />
                    <span className="text-foreground text-[13px] font-semibold">
                        {label} options
                    </span>
                    {contextLabel && (
                        <span className="text-muted-foreground ml-auto truncate text-xs">
                            {contextLabel}
                        </span>
                    )}
                </div>
                <AgentOptionsPanel
                    key={agentType}
                    backendId={backendId}
                    projectId={projectId}
                    agentType={agentType}
                    value={initialOptions}
                    onRun={(options) => {
                        onRunWithOptions(options);
                        closeMenu();
                    }}
                />
            </SubContent>
        </Sub>
    );
}

export { AgentOptionsSubItem };
export type { AgentOptionMenuComponents };
