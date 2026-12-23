import { useState, useCallback } from "react";
import { isAgentType } from "@taskflow/shared";
import type { ActionInline } from "@taskflow/shared";
import { Input } from "@/components/ui/input";
import { ExpandableTextarea } from "@/components/ui/expandable-textarea";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { AgentOptionsPanel } from "@/components/workspace/AgentOptionsPanel";
import { editedMode } from "@/lib/saved-mode";

interface InlineActionEditorProps {
    backendId?: string;
    projectId?: string;
    entryId: string;
    inline: ActionInline;
    onUpdate: (entryId: string, updates: Partial<ActionInline>) => void;
    onSessionTypeChange: (entryId: string, value: string) => void;
}

function InlineActionEditor({
    backendId,
    projectId,
    entryId,
    inline,
    onUpdate,
    onSessionTypeChange,
}: InlineActionEditorProps) {
    const [resetCounter, setResetCounter] = useState(0);

    const handleResetAgentOptions = useCallback(() => {
        onUpdate(entryId, { agentOptions: undefined, sessionMode: "default" });
        setResetCounter((c) => c + 1);
    }, [entryId, onUpdate]);

    return (
        <div className="border-border mt-3 flex flex-col gap-2 border-t pt-3">
            <Input
                value={inline.name}
                onChange={(e) => onUpdate(entryId, { name: e.target.value })}
                placeholder="Inline action name"
            />
            <Select
                value={inline.sessionType}
                onValueChange={(value) => onSessionTypeChange(entryId, value)}>
                <SelectTrigger>
                    <SelectValue />
                </SelectTrigger>
                <SelectContent>
                    <SelectItem value="claude">Claude</SelectItem>
                    <SelectItem value="codex">Codex</SelectItem>
                    <SelectItem value="opencode">OpenCode</SelectItem>
                    <SelectItem value="pi">Pi</SelectItem>
                    <SelectItem value="kimi">Kimi</SelectItem>
                    <SelectItem value="antigravity">Antigravity</SelectItem>
                    <SelectItem value="shell">Shell</SelectItem>
                </SelectContent>
            </Select>
            <ExpandableTextarea
                value={inline.prompt}
                onChange={(e) => onUpdate(entryId, { prompt: e.target.value })}
                placeholder={
                    inline.sessionType === "shell"
                        ? "Command to run in the terminal..."
                        : "Inline action prompt"
                }
                className="min-h-[120px]"
                dialogTitle="Inline Action Prompt"
            />
            {inline.sessionType !== "shell" &&
                (isAgentType(inline.sessionType) ? (
                    <div className="border-border rounded-md border p-1">
                        {inline.sessionType === "codex" && !projectId && (
                            <p className="text-muted-foreground mb-2 text-xs">
                                Models for the default account; launch may inherit a project account
                            </p>
                        )}
                        <AgentOptionsPanel
                            backendId={backendId}
                            projectId={projectId}
                            key={`${entryId}-${inline.sessionType}-${resetCounter}`}
                            agentType={inline.sessionType}
                            value={inline.agentOptions}
                            emitOnMount
                            onChange={(options) => onUpdate(entryId, { agentOptions: options })}
                            onReset={handleResetAgentOptions}
                            savedSessionMode={{
                                value: editedMode(inline),
                                onChange: (sessionMode) => onUpdate(entryId, { sessionMode }),
                            }}
                        />
                    </div>
                ) : (
                    <div className="border-border text-muted-foreground rounded-md border p-2 text-sm">
                        This action uses an agent that is no longer supported ({inline.sessionType}
                        ). Select a different session type.
                    </div>
                ))}
        </div>
    );
}

export { InlineActionEditor };
