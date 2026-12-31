import { useId, useRef } from "react";
import {
    AGENT_DISPLAY_NAMES,
    ALL_AGENT_TYPES,
    isAgentType,
    type AgentAvailability,
    type AgentType,
} from "@taskflow/shared";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { Button } from "@/components/ui/button";
import { ChoiceRadio } from "@/components/ui/choice-radio";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { AGENT_META } from "@/components/workspace/tab-constants";
import { isAgentAvailable } from "@/hooks/useAgentAvailability";
import { useSettingsStore } from "@/stores/settings-store";

export type StartWith = AgentType | "flow" | "none";

function AgentGlyph({ type }: { type: AgentType }) {
    const { icon: Icon, colorClass } = AGENT_META[type];
    return <Icon className={`h-4 w-4 shrink-0 ${colorClass}`} />;
}

/**
 * What a new task starts with. The workspace toolbar's agents are buttons; the others, and a
 * flow, are in the menu behind the arrow until one of them is chosen.
 */
export function StartWithPicker({
    value,
    onChange,
    agents,
    hasFlows,
}: {
    value: StartWith;
    onChange: (value: StartWith) => void;
    agents: AgentAvailability[];
    hasFlows: boolean;
}) {
    const name = useId();
    const groupRef = useRef<HTMLFieldSetElement>(null);
    const pickedInMenu = useRef(false);
    const favorites = useSettingsStore(
        (s) => s.settings?.general.favoriteAgents ?? ALL_AGENT_TYPES,
    );
    const hidden = ALL_AGENT_TYPES.filter((type) => !favorites.includes(type));
    const hasHiddenAgents = hidden.some((type) => isAgentAvailable(agents, type));
    const isChosenHidden = value === "flow" || (isAgentType(value) && hidden.includes(value));
    const choices: StartWith[] = ["none", ...favorites, ...(isChosenHidden ? [value] : [])];

    const pickInMenu = (choice: StartWith) => {
        pickedInMenu.current = true;
        onChange(choice);
    };

    return (
        <fieldset ref={groupRef} className="m-0 min-w-0 border-0 p-0">
            <legend className="text-muted-foreground mb-1.5 p-0 text-sm font-medium">
                Start immediately with
            </legend>
            <div className="flex flex-wrap items-center gap-1.5">
                {choices.map((choice) => {
                    const missing = isAgentType(choice) && !isAgentAvailable(agents, choice);
                    return (
                        <ChoiceRadio
                            key={choice}
                            name={name}
                            value={choice}
                            checked={choice === value}
                            disabled={missing}
                            onChange={() => onChange(choice)}
                            title={missing ? "Not installed" : undefined}
                            className="h-(--control-height) gap-1.5 py-0 whitespace-nowrap has-disabled:opacity-50">
                            {isAgentType(choice) && <AgentGlyph type={choice} />}
                            {isAgentType(choice)
                                ? AGENT_DISPLAY_NAMES[choice]
                                : choice === "flow"
                                  ? "Flow"
                                  : "Don't start"}
                        </ChoiceRadio>
                    );
                })}
                {(hasHiddenAgents || hasFlows) && (
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button
                                variant="ghost"
                                size="icon"
                                aria-label="More options"
                                tooltip="More options">
                                <PenIcon name="chevron" turn="down" className="h-3.5 w-3.5" />
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent
                            align="end"
                            onCloseAutoFocus={() => {
                                // The choice has a button now. On the arrow, focus would also
                                // open its tooltip over the other buttons.
                                if (!pickedInMenu.current) return;
                                pickedInMenu.current = false;
                                groupRef.current
                                    ?.querySelector<HTMLInputElement>("input:checked")
                                    ?.focus();
                            }}>
                            {hidden.map((type) => {
                                const available = isAgentAvailable(agents, type);
                                return (
                                    <DropdownMenuItem
                                        key={type}
                                        disabled={!available}
                                        onSelect={() => pickInMenu(type)}>
                                        <AgentGlyph type={type} />
                                        {AGENT_DISPLAY_NAMES[type]}
                                        {!available && " (not installed)"}
                                    </DropdownMenuItem>
                                );
                            })}
                            {hidden.length > 0 && hasFlows && <DropdownMenuSeparator />}
                            {hasFlows && (
                                <DropdownMenuItem onSelect={() => pickInMenu("flow")}>
                                    Flow
                                </DropdownMenuItem>
                            )}
                        </DropdownMenuContent>
                    </DropdownMenu>
                )}
            </div>
        </fieldset>
    );
}
