import { useState, useCallback } from "react";
import type { Project } from "@taskflow/shared";
import type { Scoped } from "@/lib/backend-scope";
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogFooter,
    DialogDescription,
} from "@/components/ui/dialog";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { useProjectStore } from "@/stores/project-store";
import { useLocalOnlyHint } from "@/hooks/useIsLocalBackend";

interface MissingLocationDialogProps {
    project: Scoped<Project> | null;
    open: boolean;
    onOpenChange: (open: boolean) => void;
}

export function MissingLocationDialog({ project, open, onOpenChange }: MissingLocationDialogProps) {
    const updateProject = useProjectStore((s) => s.updateProject);
    const removeProject = useProjectStore((s) => s.removeProject);
    const [confirmRemoveOpen, setConfirmRemoveOpen] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // The picker lists this machine's folders; a remote project's path is on its own.
    const localOnlyHint = useLocalOnlyHint(project?.backendId ?? null);

    const handleChangeLocation = useCallback(async () => {
        if (!project || localOnlyHint) return;
        setError(null);
        const selected = await window.taskflow?.selectProjectDirectory();
        if (!selected) return;
        try {
            await updateProject(project, { path: selected });
            onOpenChange(false);
        } catch (err) {
            setError(err instanceof Error ? err.message : "Failed to update project location");
        }
    }, [project, localOnlyHint, updateProject, onOpenChange]);

    const handleRemove = useCallback(async () => {
        if (!project) return;
        await removeProject(project);
        setConfirmRemoveOpen(false);
        onOpenChange(false);
    }, [project, removeProject, onOpenChange]);

    if (!project) return null;

    return (
        <>
            <Dialog open={open} onOpenChange={onOpenChange}>
                <DialogContent message className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>Project Location Not Found</DialogTitle>
                        <DialogDescription>
                            The directory for <strong>{project.name}</strong> was not found at:
                        </DialogDescription>
                    </DialogHeader>

                    <code className="bg-foreground/8 text-foreground rounded-md px-2 py-1 text-sm break-all">
                        {project.path}
                    </code>

                    {error && <p className="text-destructive-text text-sm">{error}</p>}

                    <DialogFooter>
                        <Button
                            variant="destructive"
                            size="lg"
                            onClick={() => setConfirmRemoveOpen(true)}>
                            Remove Project
                        </Button>
                        {/* A disabled button takes no pointer events, so the wrapper carries the tooltip. */}
                        <span title={localOnlyHint ?? undefined}>
                            <Button
                                size="lg"
                                onClick={() => void handleChangeLocation()}
                                disabled={localOnlyHint !== null}>
                                <PenIcon name="folder-open" className="h-4 w-4" />
                                Change Location
                            </Button>
                        </span>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <AlertDialog open={confirmRemoveOpen} onOpenChange={setConfirmRemoveOpen}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>Remove Project?</AlertDialogTitle>
                        <AlertDialogDescription>
                            This will remove <strong>{project.name}</strong> and delete all its
                            tasks. This action cannot be undone.
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <AlertDialogAction
                            onClick={() => void handleRemove()}
                            variant="destructive">
                            Remove
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </>
    );
}
