import { useEffect, useRef, useState } from "react";
import { MSG } from "@taskflow/shared";
import type {
    GitBranchDeletePayload,
    GitBranchDeletePreview,
    GitBranchDeletePreviewPayload,
} from "@taskflow/shared";
import { PenIcon } from "@/components/pen-icons/PenIcon";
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
import { sendRequest } from "@/lib/connection-registry";
import { cn } from "@/lib/utils";

type Choice = GitBranchDeletePayload["remove"];
type Part = keyof Choice;

const PARTS: Part[] = ["worktree", "local", "origin"];
const LABELS: Record<Part, string> = {
    worktree: "Worktree",
    local: "Local branch",
    origin: "On origin",
};
const ONLY_PART: Record<Part, string> = {
    worktree: "This removes the worktree.",
    local: "This deletes the local branch.",
    origin: "This deletes the branch on origin.",
};
const NOTHING: Choice = { worktree: false, local: false, origin: false };

/** What there is to delete. */
function partsOf(preview: GitBranchDeletePreview): Part[] {
    return PARTS.filter((part) => preview[part] !== null);
}

/** What will be deleted: what was ticked by hand, else what is safe to suggest. */
function choiceFor(preview: GitBranchDeletePreview, ticked: Partial<Choice>): Choice {
    const { local, origin, originReached, merged, worktree } = preview;
    const canDeleteOrigin = origin !== null && originReached === true;
    const parts = partsOf(preview);
    if (parts.length === 1)
        return { ...NOTHING, [parts[0]]: parts[0] !== "origin" || canDeleteOrigin };
    const removesWorktree = worktree !== null && (ticked.worktree ?? true);
    return {
        worktree: removesWorktree,
        // Git keeps a branch that is checked out.
        local: local !== null && (ticked.local ?? true) && (worktree === null || removesWorktree),
        origin: canDeleteOrigin && (ticked.origin ?? merged),
    };
}

/** The commits that this choice loses. */
function lossFor({ lost }: GitBranchDeletePreview, { local, origin }: Choice): number {
    if (local) return origin ? lost.both : lost.local;
    return origin ? lost.origin : 0;
}

function counted(count: number, thing: string): string {
    return `${count} ${thing}${count === 1 ? "" : "s"}`;
}

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

interface DeleteBranchDialogProps {
    project: { backendId: string; id: string };
    branch: string;
    onClose: () => void;
}

/** Asks what of a branch to delete, after its machine said what that would lose. */
export function DeleteBranchDialog({ project, branch, onClose }: DeleteBranchDialogProps) {
    const { backendId, id: projectId } = project;
    const [check, setCheck] = useState(0);
    const [preview, setPreview] = useState<GitBranchDeletePreview | null>(null);
    const [failure, setFailure] = useState<{ message: string; retry: string } | null>(null);
    const [ticked, setTicked] = useState<Partial<Choice>>({});
    const [deleting, setDeleting] = useState(false);
    // Two clicks can come before a render.
    const sentRef = useRef(false);

    useEffect(() => {
        let closed = false;
        const payload: GitBranchDeletePreviewPayload = { projectId, branch };
        sendRequest<GitBranchDeletePreview>(backendId, MSG.GIT_BRANCH_DELETE_PREVIEW, payload).then(
            (answer) => {
                if (!closed) setPreview(answer);
            },
            (error: unknown) => {
                if (!closed) setFailure({ message: messageOf(error), retry: "Retry" });
            },
        );
        return () => {
            closed = true;
        };
    }, [backendId, projectId, branch, check]);

    const checkAgain = () => {
        setFailure(null);
        setPreview(null);
        setCheck((count) => count + 1);
    };

    const choice = preview ? choiceFor(preview, ticked) : NOTHING;
    const lost = preview ? lossFor(preview, choice) : 0;
    const changedFiles = preview?.worktree?.changedFiles ?? 0;
    const hasChoice = PARTS.some((part) => choice[part]);

    const handleDelete = async () => {
        if (!preview || sentRef.current) return;
        sentRef.current = true;
        setDeleting(true);
        const { local, origin, originReached } = preview;
        const payload: GitBranchDeletePayload = {
            projectId,
            branch,
            remove: choice,
            seen: { local, origin, originReached, changedFiles, lost },
        };
        try {
            await sendRequest(backendId, MSG.GIT_BRANCH_DELETE, payload);
            onClose();
        } catch (error) {
            setFailure({ message: messageOf(error), retry: "Check again" });
        } finally {
            sentRef.current = false;
            setDeleting(false);
        }
    };

    const toggle = (part: Part, isTicked: boolean) => {
        const next: Partial<Choice> = { ...ticked, [part]: isTicked };
        if (part === "worktree" && !isTicked) next.local = false;
        if (part === "local" && isTicked) next.worktree = true;
        setTicked(next);
    };

    return (
        <AlertDialog
            open
            onOpenChange={(open) => {
                if (!open && !deleting) onClose();
            }}>
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle className="[overflow-wrap:anywhere]">
                        Delete branch &quot;{branch}&quot;?
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                        {preview ? describe(preview) : failure ? "" : "Checking the branch…"}
                    </AlertDialogDescription>
                </AlertDialogHeader>
                {preview && (
                    <div className="flex flex-col gap-3 text-[13px]">
                        <PartChoice
                            preview={preview}
                            choice={choice}
                            disabled={deleting || failure !== null}
                            onToggle={toggle}
                        />
                        {(lost > 0 || (choice.worktree && changedFiles > 0)) && (
                            <div className="text-warning space-y-1">
                                {lost > 0 && <p>{counted(lost, "commit")} will be lost.</p>}
                                {lost > 0 &&
                                    choice.local &&
                                    preview.origin !== null &&
                                    preview.originReached !== true && (
                                        <p>
                                            Could not check origin, so commits may still be there.
                                        </p>
                                    )}
                                {choice.worktree && changedFiles > 0 && (
                                    <p>{counted(changedFiles, "uncommitted file")} will be lost.</p>
                                )}
                            </div>
                        )}
                    </div>
                )}
                {failure && (
                    <p
                        role="alert"
                        className="text-destructive-text text-[13px] [overflow-wrap:anywhere] whitespace-pre-wrap">
                        {failure.message}
                    </p>
                )}
                <AlertDialogFooter>
                    <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                        variant={failure ? "default" : "destructive"}
                        disabled={!failure && (!hasChoice || deleting)}
                        onClick={(e) => {
                            // It would close the dialog.
                            e.preventDefault();
                            if (failure) checkAgain();
                            else void handleDelete();
                        }}>
                        {deleting && <PenIcon name="spinner" className="animate-spin" />}
                        {failure ? failure.retry : "Delete"}
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}

function describe(preview: GitBranchDeletePreview): string {
    const parts = partsOf(preview);
    return parts.length === 1 ? ONLY_PART[parts[0]] : "Choose what to delete.";
}

interface PartChoiceProps {
    preview: GitBranchDeletePreview;
    choice: Choice;
    disabled: boolean;
    onToggle: (part: Part, isTicked: boolean) => void;
}

/** A checkbox for each thing there is, if there are several. */
function PartChoice({ preview, choice, disabled, onToggle }: PartChoiceProps) {
    const parts = partsOf(preview);
    const isOriginOff = preview.origin !== null && preview.originReached !== true;
    const originNote = isOriginOff && (
        <span className="text-ansi-comment">Could not reach origin</span>
    );
    if (parts.length === 1) return originNote || null;
    return (
        <div className="flex flex-col items-start gap-2">
            {parts.map((part) => {
                const isOff = part === "origin" && isOriginOff;
                return (
                    <label
                        key={part}
                        className={cn("flex items-center gap-2", isOff && "opacity-70")}>
                        <input
                            type="checkbox"
                            className="accent-accent size-3.5 shrink-0"
                            checked={choice[part]}
                            disabled={disabled || isOff}
                            onChange={(e) => onToggle(part, e.target.checked)}
                        />
                        {LABELS[part]}
                        {part === "origin" && originNote}
                    </label>
                );
            })}
        </div>
    );
}
