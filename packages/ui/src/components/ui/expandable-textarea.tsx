import * as React from "react";
import { useState, useCallback } from "react";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { Textarea } from "@/components/ui/textarea";
import { MonacoEditorDialog } from "@/components/ui/monaco-editor-dialog";
import { useUIStore } from "@/stores/ui-store";

interface ExpandableTextareaProps extends React.ComponentProps<"textarea"> {
    dialogTitle?: string;
    showInfoButton?: boolean;
    /** The text in the expanded editor, which `onChange` gets only once it closes; then null. */
    onExpandedEdit?: (value: string | null) => void;
}

const ExpandableTextarea = React.forwardRef<HTMLTextAreaElement, ExpandableTextareaProps>(
    (
        {
            className,
            dialogTitle,
            onChange,
            showInfoButton = true,
            onExpandedEdit,
            value,
            ...props
        },
        ref,
    ) => {
        const [editorOpen, setEditorOpen] = useState(false);
        const openAgentOperationsHelp = useUIStore((s) => s.openAgentOperationsHelp);

        const handleEditorClose = useCallback(
            (newValue: string) => {
                if (onChange) {
                    const syntheticEvent = {
                        target: { value: newValue },
                    } as React.ChangeEvent<HTMLTextAreaElement>;
                    onChange(syntheticEvent);
                }
            },
            [onChange],
        );

        const handleEditorOpenChange = useCallback(
            (open: boolean) => {
                setEditorOpen(open);
                if (!open) onExpandedEdit?.(null);
            },
            [onExpandedEdit],
        );

        return (
            <>
                <div className="relative">
                    <Textarea
                        ref={ref}
                        className={className}
                        value={value}
                        onChange={onChange}
                        {...props}
                    />
                    {showInfoButton && (
                        <button
                            type="button"
                            className="text-muted-foreground hover:text-foreground absolute -top-6 right-7 rounded-sm p-0.5 opacity-60 transition-opacity hover:opacity-100"
                            onClick={openAgentOperationsHelp}
                            tabIndex={-1}
                            aria-label="What agents can do">
                            <PenIcon name="help" className="size-3.5" />
                        </button>
                    )}
                    <button
                        type="button"
                        className="text-muted-foreground hover:text-foreground absolute -top-6 right-1.5 rounded-sm p-0.5 opacity-60 transition-opacity hover:opacity-100"
                        onClick={() => setEditorOpen(true)}
                        tabIndex={-1}
                        aria-label="Expand editor">
                        <PenIcon name="maximize" className="size-3.5" />
                    </button>
                </div>
                <MonacoEditorDialog
                    open={editorOpen}
                    onOpenChange={handleEditorOpenChange}
                    value={typeof value === "string" ? value : ""}
                    onClose={handleEditorClose}
                    onEdit={onExpandedEdit}
                    title={dialogTitle}
                />
            </>
        );
    },
);

ExpandableTextarea.displayName = "ExpandableTextarea";

export { ExpandableTextarea };
