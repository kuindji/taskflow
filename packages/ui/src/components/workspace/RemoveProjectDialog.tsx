import { useState, useCallback, useEffect } from "react";
import type { Project } from "@taskflow/shared";
import type { Scoped } from "@/lib/backend-scope";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";

interface RemoveProjectDialogProps {
    open: boolean;
    project: Scoped<Project>;
    onOpenChange: (open: boolean) => void;
    onRemove: (project: Scoped<Project>) => void;
    onArchive: (project: Scoped<Project>) => void;
}

export function RemoveProjectDialog({
    open,
    project,
    onOpenChange,
    onRemove,
    onArchive,
}: RemoveProjectDialogProps) {
    const [keepData, setKeepData] = useState(true);

    // The dialog stays mounted: a switch turned off and cancelled must not
    // make the next open default to deleting.
    useEffect(() => {
        if (open) setKeepData(true);
    }, [open]);

    const handleConfirm = useCallback(() => {
        if (keepData) {
            onArchive(project);
        } else {
            onRemove(project);
        }
        onOpenChange(false);
    }, [keepData, project, onRemove, onArchive, onOpenChange]);

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent message className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>Remove project</DialogTitle>
                    <DialogDescription>
                        {keepData
                            ? `Archive "${project.name}"? Its tasks, schedules, and project data will remain available.`
                            : `Permanently remove "${project.name}" and delete all of its tasks? This cannot be undone.`}
                    </DialogDescription>
                </DialogHeader>

                <div className="flex items-center gap-2">
                    <Switch
                        id="keep-project-data"
                        checked={keepData}
                        onCheckedChange={setKeepData}
                    />
                    <Label htmlFor="keep-project-data" className="cursor-pointer text-sm">
                        Keep project data
                    </Label>
                </div>

                <DialogFooter>
                    <Button variant="secondary" size="lg" onClick={() => onOpenChange(false)}>
                        Cancel
                    </Button>
                    <Button
                        variant={keepData ? "default" : "destructive"}
                        size="lg"
                        onClick={handleConfirm}>
                        {keepData ? "Archive" : "Remove"}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
