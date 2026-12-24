import { useState } from "react";
import {
    AGENT_DISPLAY_NAMES,
    AUTO_COMPACT_MIN_TOKENS,
    formatAutoCompactTokens,
    normalizeAutoCompactTokens,
    parseAutoCompactTokens,
    type AccountAgentType,
} from "@taskflow/shared";
import { Input } from "@/components/ui/input";
import { SettingRow } from "./SettingRow";

interface AutoCompactRowProps {
    agent: AccountAgentType;
    value: number | undefined;
    /** Null goes back to what the CLI does by itself. */
    onChange: (tokens: number | null) => void;
}

/** Saved on Enter or when the field is left: half a number is a limit, too. */
function AutoCompactRow({ agent, value, onChange }: AutoCompactRowProps) {
    const [draft, setDraft] = useState<string | null>(null);

    const commit = () => {
        if (draft === null) return;
        setDraft(null);
        if (draft.trim() === "") {
            if (value !== undefined) onChange(null);
            return;
        }
        const tokens = normalizeAutoCompactTokens(agent, parseAutoCompactTokens(draft));
        if (tokens !== undefined && tokens !== value) onChange(tokens);
    };

    return (
        <SettingRow
            label="Compact Automatically At"
            hint={`Context size at which ${AGENT_DISPLAY_NAMES[agent]} compacts the chat, e.g. 200k. At least ${formatAutoCompactTokens(AUTO_COMPACT_MIN_TOKENS[agent])}. Empty: ${AGENT_DISPLAY_NAMES[agent]} decides. Used from a session's next start.`}>
            <Input
                className="w-[220px]"
                aria-label="Compact automatically at"
                placeholder="Default"
                value={draft ?? formatAutoCompactTokens(value)}
                onChange={(event) => setDraft(event.target.value)}
                onBlur={commit}
                onKeyDown={(event) => {
                    if (event.key === "Enter") commit();
                }}
            />
        </SettingRow>
    );
}

export { AutoCompactRow };
