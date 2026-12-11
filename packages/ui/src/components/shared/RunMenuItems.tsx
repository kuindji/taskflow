import { useMemo, type ComponentType } from "react";
import { AGENT_DISPLAY_NAMES, ALL_AGENT_TYPES, type AgentType } from "@taskflow/shared";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { ClaudeIcon } from "@/components/icons/ClaudeIcon";
import { isAgentAvailable } from "@/hooks/useAgentAvailability";
import { canRunAction, hasRunMenuItems, offersFlows } from "@/lib/run-menu";
import type { RunMenuData, RunMenuCallbacks } from "@/lib/run-menu";
import { AGENT_META } from "@/components/workspace/tab-constants";
import {
    AgentOptionsSubItem,
    type AgentOptionMenuComponents,
} from "@/components/shared/AgentOptionsSubItem";

interface MenuComponents extends AgentOptionMenuComponents {
    Separator: ComponentType<object>;
}

interface RunMenuItemsProps {
    data: RunMenuData;
    callbacks: RunMenuCallbacks;
    components: MenuComponents;
}

function RunMenuItems({ data, callbacks, components }: RunMenuItemsProps) {
    const { Sub, SubTrigger, SubContent, Item, Separator } = components;

    const scriptNames = useMemo(() => Object.keys(data.scripts), [data.scripts]);
    const hasClaudeAgent = isAgentAvailable(data.agents, "claude");
    const showFlows = offersFlows(data);
    const hasStaticItems = showFlows || data.standaloneActions.length > 0;
    const hasTopSection =
        scriptNames.length > 0 || (data.agentCommands.length > 0 && hasClaudeAgent);
    const isEmpty = !data.loading && !hasRunMenuItems(data);

    return (
        <>
            {data.loading && !hasStaticItems && <Item disabled>Loading...</Item>}
            {isEmpty && <Item disabled>Nothing to run</Item>}
            {data.loading && hasStaticItems && (
                <>
                    <Item disabled>Loading scripts...</Item>
                    <Separator />
                </>
            )}
            {scriptNames.length > 0 && (
                <Sub>
                    <SubTrigger>
                        <PenIcon name="terminal" className="h-4 w-4" />
                        package.json
                    </SubTrigger>
                    <SubContent>
                        {scriptNames.map((name) => (
                            <Item key={name} onSelect={() => callbacks.onRunScript(name)}>
                                <PenIcon name="terminal" className="h-4 w-4" />
                                {name}
                                <span className="text-muted-foreground group-focus:text-accent-foreground/75 ml-auto text-xs">
                                    {data.defaultRuntime}
                                </span>
                            </Item>
                        ))}
                    </SubContent>
                </Sub>
            )}
            {data.agentCommands.length > 0 && hasClaudeAgent && (
                <Sub>
                    <SubTrigger disabled={!data.online}>
                        <ClaudeIcon className="h-4 w-4" />
                        .claude
                    </SubTrigger>
                    <SubContent>
                        {data.agentCommands.map((cmd) => (
                            <Item
                                key={`${cmd.source}:${cmd.name}`}
                                onSelect={() => callbacks.onRunAgentCommand(cmd)}>
                                <ClaudeIcon className="h-4 w-4" />
                                {cmd.name}
                                <span className="text-muted-foreground group-focus:text-accent-foreground/75 ml-auto text-xs">
                                    {cmd.source}
                                </span>
                            </Item>
                        ))}
                    </SubContent>
                </Sub>
            )}
            {showFlows && (
                <>
                    {hasTopSection && <Separator />}
                    <Sub>
                        <SubTrigger disabled={!data.online}>
                            <PenIcon name="workflow" className="h-4 w-4" />
                            Flows
                        </SubTrigger>
                        <SubContent>
                            {data.flows.map((f) => (
                                <Item key={f.id} onSelect={() => callbacks.onStartFlow(f.id)}>
                                    {f.name}
                                </Item>
                            ))}
                        </SubContent>
                    </Sub>
                </>
            )}
            {data.standaloneActions.length > 0 && (
                <>
                    {hasTopSection && !showFlows && <Separator />}
                    <Sub>
                        <SubTrigger
                            disabled={
                                !data.standaloneActions.some((a) =>
                                    canRunAction(a, data.online, data.agents),
                                )
                            }>
                            <PenIcon name="event" className="h-4 w-4" />
                            Actions
                        </SubTrigger>
                        <SubContent>
                            {data.standaloneActions.map((a) => {
                                if (a.sessionType === "shell") {
                                    return (
                                        <Item key={a.id} onSelect={() => callbacks.onRunAction(a)}>
                                            <PenIcon name="terminal" className="h-4 w-4" />
                                            <span className="truncate">{a.name}</span>
                                            <span className="text-muted-foreground group-focus:text-accent-foreground/75 ml-auto text-xs">
                                                shell
                                            </span>
                                        </Item>
                                    );
                                }

                                const defaultAgent: AgentType = a.sessionType;
                                const defaultMeta = AGENT_META[defaultAgent];
                                const DefaultIcon = defaultMeta.icon;
                                const defaultAvailable = isAgentAvailable(
                                    data.agents,
                                    defaultAgent,
                                );
                                const actionEnabled = canRunAction(a, data.online, data.agents);
                                const otherAgents = ALL_AGENT_TYPES.filter(
                                    (t) => t !== defaultAgent,
                                );

                                return (
                                    <Sub key={a.id}>
                                        <SubTrigger
                                            disabled={!actionEnabled}
                                            onActivate={
                                                data.online && defaultAvailable
                                                    ? () => callbacks.onRunAction(a)
                                                    : undefined
                                            }>
                                            <DefaultIcon className="h-4 w-4" />
                                            <span className="min-w-0 flex-1 truncate">
                                                {a.name}
                                            </span>
                                            <span className="text-muted-foreground group-focus:text-accent-foreground/75 shrink-0 text-xs">
                                                {AGENT_DISPLAY_NAMES[defaultAgent]}
                                            </span>
                                        </SubTrigger>
                                        <SubContent>
                                            <AgentOptionsSubItem
                                                agentType={defaultAgent}
                                                available={defaultAvailable}
                                                online={data.online}
                                                badge="default"
                                                contextLabel={a.name}
                                                backendId={data.backendId}
                                                projectId={data.projectId}
                                                initialOptions={a.agentOptions}
                                                components={components}
                                                onRunDefault={() => callbacks.onRunAction(a)}
                                                onRunWithOptions={(options) =>
                                                    callbacks.onRunAction(a, {
                                                        agentType: defaultAgent,
                                                        agentOptions: options,
                                                    })
                                                }
                                            />
                                            <Separator />
                                            {otherAgents.map((otherAgent) => (
                                                <AgentOptionsSubItem
                                                    key={otherAgent}
                                                    agentType={otherAgent}
                                                    available={isAgentAvailable(
                                                        data.agents,
                                                        otherAgent,
                                                    )}
                                                    online={data.online}
                                                    contextLabel={a.name}
                                                    backendId={data.backendId}
                                                    projectId={data.projectId}
                                                    components={components}
                                                    onRunDefault={() =>
                                                        callbacks.onRunAction(a, {
                                                            agentType: otherAgent,
                                                        })
                                                    }
                                                    onRunWithOptions={(options) =>
                                                        callbacks.onRunAction(a, {
                                                            agentType: otherAgent,
                                                            agentOptions: options,
                                                        })
                                                    }
                                                />
                                            ))}
                                        </SubContent>
                                    </Sub>
                                );
                            })}
                        </SubContent>
                    </Sub>
                </>
            )}
        </>
    );
}

export { RunMenuItems };
export type { MenuComponents };
