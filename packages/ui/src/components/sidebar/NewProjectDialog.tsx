import { useState, useCallback, useEffect } from "react";
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogFooter,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { usePrimaryBackend } from "@/hooks/usePrimaryBackend";
import { useLocalOnlyHint } from "@/hooks/useIsLocalBackend";
import { useLastValue } from "@/hooks/useLastValue";

interface NewProjectDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onSubmit: (path: string) => void;
    error?: string | null;
}

export function NewProjectDialog({ open, onOpenChange, onSubmit, error }: NewProjectDialogProps) {
    const [path, setPath] = useState("");

    const hasElectronPicker = typeof window.taskflow?.selectProjectDirectory === "function";
    // A new project is added to primary; the picker lists this machine's folders.
    const localOnlyHint = useLocalOnlyHint(usePrimaryBackend());

    // The owner clears the error along with closing.
    const shownError = useLastValue(open ? (error ?? "") : null);

    // Not in the close handler: the dialog fades out with what it showed last.
    useEffect(() => {
        if (!open) setPath("");
    }, [open]);

    const canSubmit = path.trim() !== "";

    const handleSubmit = useCallback(() => {
        if (!canSubmit) return;
        onSubmit(path.trim());
    }, [canSubmit, path, onSubmit]);

    const handleBrowse = useCallback(async () => {
        if (localOnlyHint) return;
        const selected = await window.taskflow?.selectProjectDirectory();
        if (selected) setPath(selected);
    }, [localOnlyHint]);

    const handleKeyDown = useCallback(
        (e: React.KeyboardEvent) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && canSubmit) {
                e.preventDefault();
                handleSubmit();
            }
        },
        [canSubmit, handleSubmit],
    );

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="sm:max-w-md" onKeyDown={handleKeyDown}>
                <DialogHeader>
                    <DialogTitle>Add Project</DialogTitle>
                </DialogHeader>

                <div className="flex flex-col gap-3">
                    <div className="flex flex-col gap-1.5">
                        <Label htmlFor="new-project-path">Directory</Label>
                        {hasElectronPicker ? (
                            // A disabled button takes no pointer events, so the wrapper carries the tooltip.
                            <span title={localOnlyHint ?? undefined} className="flex flex-col">
                                <Button
                                    variant="outline"
                                    onClick={handleBrowse}
                                    disabled={localOnlyHint !== null}
                                    className="justify-start gap-2 font-normal">
                                    <PenIcon name="folder-open" className="h-4 w-4 shrink-0" />
                                    <span className="truncate text-left">
                                        {path || "Select a directory..."}
                                    </span>
                                </Button>
                            </span>
                        ) : (
                            <Input
                                id="new-project-path"
                                placeholder="/path/to/project"
                                value={path}
                                onChange={(e) => setPath(e.target.value)}
                            />
                        )}
                    </div>

                    {shownError && <p className="text-destructive-text text-xs">{shownError}</p>}
                </div>

                <DialogFooter>
                    <Button variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
                        Cancel
                    </Button>
                    <Button size="sm" onClick={handleSubmit} disabled={!canSubmit}>
                        Add Project
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
