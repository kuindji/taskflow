import { popoverRow, popoverRowSelected } from "@/components/ui/overlay-styles";
import { cn } from "@/lib/utils";

interface ModelDefaultOptionProps {
    /** Agent name shown in the row, e.g. "Codex". */
    agent: string;
    /** True when no model override is set. */
    selected: boolean;
    onSelect: () => void;
    /** Session pickers: the Settings model an unset model launches with. */
    inheritedLabel?: string;
}

/**
 * The model picker row that clears the override: the agent CLI picks its own
 * model, or in a session picker the machine's Settings model applies.
 */
function ModelDefaultOption({
    agent,
    selected,
    onSelect,
    inheritedLabel,
}: ModelDefaultOptionProps) {
    return (
        <button
            type="button"
            className={cn(popoverRow, "flex-col items-start", selected && popoverRowSelected)}
            onClick={onSelect}>
            <span>{inheritedLabel ?? `${agent} default`}</span>
            <span className="text-ansi-comment text-[11px]">
                {inheritedLabel ? "Follow the Settings model" : "Follow the installed CLI default"}
            </span>
        </button>
    );
}

export { ModelDefaultOption };
