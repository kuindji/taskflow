import { useEffect, useRef, useState } from "react";
import { loadPiModels } from "@/lib/agent-discovery";
import { PiOptions } from "@/components/shared/PiOptions";
import { useBackendStore } from "@/stores/backend-store";
import { settingsSetter } from "@/components/shared/launch-defaults";
import type { PiThinkingLevel } from "@taskflow/shared";

interface PiSectionProps {
    loadModels?: typeof loadPiModels;
    defaultModel: string;
    thinking: PiThinkingLevel;
    tools: string;
    onModelChange: (value: string) => void;
    onThinkingChange: (value: PiThinkingLevel) => void;
    onToolsChange: (value: string) => void;
}

function PiSection({
    loadModels,
    defaultModel,
    thinking,
    tools,
    onModelChange,
    onThinkingChange,
    onToolsChange,
}: PiSectionProps) {
    // Settings are primary's, so its Pi CLI lists the models.
    const primaryId = useBackendStore((s) => s.primaryId);
    const [toolsDraft, setToolsDraft] = useState(tools);
    const toolsDraftRef = useRef(toolsDraft);
    const savedToolsRef = useRef(tools);
    const onToolsChangeRef = useRef(onToolsChange);
    const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(() => {
        toolsDraftRef.current = toolsDraft;
        savedToolsRef.current = tools;
        onToolsChangeRef.current = onToolsChange;
    }, [toolsDraft, tools, onToolsChange]);

    useEffect(() => {
        setToolsDraft(tools);
    }, [tools]);

    useEffect(() => {
        return () => {
            if (debounceRef.current) {
                clearTimeout(debounceRef.current);
                debounceRef.current = null;
            }
            if (toolsDraftRef.current !== savedToolsRef.current) {
                onToolsChangeRef.current(toolsDraftRef.current);
            }
        };
    }, []);

    const handleToolsDraftChange = (value: string | null) => {
        const next = value ?? "";
        setToolsDraft(next);
        if (debounceRef.current) clearTimeout(debounceRef.current);
        debounceRef.current = setTimeout(() => {
            debounceRef.current = null;
            if (toolsDraftRef.current !== savedToolsRef.current) {
                onToolsChangeRef.current(toolsDraftRef.current);
            }
        }, 350);
    };

    return (
        <PiOptions
            loadModels={loadModels}
            mode="defaults"
            backendId={primaryId}
            modelValue={defaultModel}
            thinkingValue={thinking}
            toolsValue={toolsDraft}
            onModelChange={onModelChange}
            onThinkingChange={settingsSetter(onThinkingChange)}
            onToolsChange={handleToolsDraftChange}
        />
    );
}

export { PiSection };
