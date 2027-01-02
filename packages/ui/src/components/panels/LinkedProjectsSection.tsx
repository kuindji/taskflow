import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { LinkedProject, Project } from "@taskflow/shared";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import type { Scoped } from "@/lib/backend-scope";
import { isStaleReply, restoreFailedBaseline, trackSave } from "@/lib/draft-baseline";
import { useProjectStore } from "@/stores/project-store";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { popoverRow } from "@/components/ui/overlay-styles";

interface LinkedProjectsSectionProps {
    project: Scoped<Project>;
}

function sameLinks(a: readonly LinkedProject[], b: readonly LinkedProject[]): boolean {
    return (
        a.length === b.length &&
        a.every((lp, i) => lp.projectId === b[i]?.projectId && lp.note === b[i]?.note)
    );
}

function LinkedProjectsSection({ project }: LinkedProjectsSectionProps) {
    const projects = useProjectStore((s) => s.projects);
    const updateProject = useProjectStore((s) => s.updateProject);
    const linkedProjects = useMemo(() => project.linkedProjects ?? [], [project.linkedProjects]);

    // The lists sent by saves whose replies are pending.
    const pendingSaves = useRef<LinkedProject[][]>([]);

    // The record is looked up when the save runs: the unmount flush can outlive
    // it, and depending on the record itself would re-arm that flush on every
    // project update.
    const saveLinkedProjects = useCallback(
        (linked: LinkedProject[]): Promise<unknown> => {
            const target = useProjectStore.getState().projects.find((p) => p.id === project.id);
            if (!target) return Promise.resolve();
            return trackSave(
                pendingSaves,
                linked,
                updateProject(target, { linkedProjects: linked }),
            );
        },
        [project.id, updateProject],
    );

    // Keep a ref to avoid stale closures in debounced callbacks. Every save
    // moves it ahead of the reply, so the next save sent meanwhile keeps its
    // change; the record replaces it below unless it is an older save's reply.
    const linkedProjectsRef = useRef<LinkedProject[]>(linkedProjects);

    const linkedIds = useMemo(
        () => new Set(linkedProjects.map((lp) => lp.projectId)),
        [linkedProjects],
    );

    // The project's own machine resolves a link when an agent starts, so a
    // project on another machine cannot be linked.
    const availableProjects = useMemo(
        () =>
            projects
                .filter(
                    (p) =>
                        p.backendId === project.backendId &&
                        p.id !== project.id &&
                        !p.hidden &&
                        !linkedIds.has(p.id),
                )
                .sort((a, b) => a.name.localeCompare(b.name)),
        [projects, project.backendId, project.id, linkedIds],
    );

    const resolvedNames = useMemo(() => {
        const map: Record<string, string> = {};
        for (const p of projects) {
            map[p.id] = p.name;
        }
        return map;
    }, [projects]);

    const [addPopoverOpen, setAddPopoverOpen] = useState(false);

    // Note drafts for debounced inline editing
    const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
    const lastSavedNotes = useRef<Record<string, string>>({});
    const noteDraftsRef = useRef<Record<string, string>>({});

    // The notes last received from the record, per link.
    const receivedNotes = useRef<Record<string, string>>({});
    const syncedProjectId = useRef<string | null>(null);

    useEffect(() => {
        noteDraftsRef.current = noteDrafts;
    }, [noteDrafts]);

    // A new project resets every draft. A note changed elsewhere (another
    // client, the TUI, the HTTP API) replaces its draft unless that draft has
    // an unsaved edit, so a later save does not write the old note back. An
    // older save's reply landing while a newer save is in flight is skipped.
    useEffect(() => {
        const fresh = syncedProjectId.current !== project.id;
        syncedProjectId.current = project.id;
        const received = receivedNotes.current;
        receivedNotes.current = Object.fromEntries(
            linkedProjects.map((lp) => [lp.projectId, lp.note]),
        );
        if (fresh) {
            pendingSaves.current = [];
            linkedProjectsRef.current = linkedProjects;
            setNoteDrafts({ ...receivedNotes.current });
            lastSavedNotes.current = { ...receivedNotes.current };
            return;
        }
        if (isStaleReply(pendingSaves.current, (sent) => sameLinks(sent, linkedProjects))) return;
        linkedProjectsRef.current = linkedProjects;
        const drafts = noteDraftsRef.current;
        const incoming: Record<string, string> = {};
        for (const lp of linkedProjects) {
            if (received[lp.projectId] === lp.note) continue;
            const draft = drafts[lp.projectId];
            if (draft !== undefined && draft !== (lastSavedNotes.current[lp.projectId] ?? "")) {
                continue;
            }
            incoming[lp.projectId] = lp.note;
            lastSavedNotes.current[lp.projectId] = lp.note;
        }
        if (Object.keys(incoming).length > 0) {
            setNoteDrafts((prev) => ({ ...prev, ...incoming }));
        }
    }, [project.id, linkedProjects]);

    const persistNotes = useCallback(
        (drafts: Record<string, string>) => {
            // Read from ref to avoid stale closure over linkedProjects
            const current = linkedProjectsRef.current;
            const updated = current.map((lp) => ({
                ...lp,
                note: drafts[lp.projectId] ?? lp.note,
            }));
            const hasChanges = updated.some(
                (lp) => lp.note !== (lastSavedNotes.current[lp.projectId] ?? ""),
            );
            if (!hasChanges) return;
            const previous = { ...lastSavedNotes.current };
            const attempted = Object.fromEntries(updated.map((lp) => [lp.projectId, lp.note]));
            lastSavedNotes.current = { ...previous, ...attempted };
            // An add or remove sent before this save's reply keeps the notes.
            linkedProjectsRef.current = updated;
            const savedProjectId = syncedProjectId.current;
            saveLinkedProjects(updated).catch((err: unknown) => {
                console.error("Failed to save linked project notes:", err);
                if (syncedProjectId.current === savedProjectId) {
                    restoreFailedBaseline(lastSavedNotes, previous, attempted);
                }
            });
        },
        [saveLinkedProjects],
    );

    // Debounce note changes
    useEffect(() => {
        const hasChanges = Object.entries(noteDrafts).some(
            ([id, note]) => note !== (lastSavedNotes.current[id] ?? ""),
        );
        if (!hasChanges) return;

        const timeoutId = window.setTimeout(() => {
            persistNotes(noteDraftsRef.current);
        }, 400);
        return () => window.clearTimeout(timeoutId);
    }, [noteDrafts, persistNotes]);

    // Flush on unmount
    useEffect(() => {
        return () => {
            persistNotes(noteDraftsRef.current);
        };
    }, [persistNotes]);

    const handleAdd = useCallback(
        (targetProjectId: string) => {
            const updated = [
                ...linkedProjectsRef.current,
                { projectId: targetProjectId, note: "" },
            ];
            linkedProjectsRef.current = updated;
            setNoteDrafts((prev) => ({ ...prev, [targetProjectId]: "" }));
            lastSavedNotes.current[targetProjectId] = "";
            setAddPopoverOpen(false);
            void saveLinkedProjects(updated).catch((err: unknown) => {
                console.error("Failed to link project:", err);
                linkedProjectsRef.current = linkedProjectsRef.current.filter(
                    (lp) => lp.projectId !== targetProjectId,
                );
                setNoteDrafts((prev) => {
                    const { [targetProjectId]: _, ...rest } = prev;
                    return rest;
                });
                const { [targetProjectId]: _, ...restSaved } = lastSavedNotes.current;
                lastSavedNotes.current = restSaved;
            });
        },
        [saveLinkedProjects],
    );

    const handleRemove = useCallback(
        (targetProjectId: string) => {
            const removedEntry = linkedProjectsRef.current.find(
                (lp) => lp.projectId === targetProjectId,
            );
            const removedNote = removedEntry?.note ?? lastSavedNotes.current[targetProjectId] ?? "";
            const updated = linkedProjectsRef.current.filter(
                (lp) => lp.projectId !== targetProjectId,
            );
            linkedProjectsRef.current = updated;
            setNoteDrafts((prev) => {
                const { [targetProjectId]: _, ...rest } = prev;
                return rest;
            });
            const { [targetProjectId]: _, ...restSaved } = lastSavedNotes.current;
            lastSavedNotes.current = restSaved;
            void saveLinkedProjects(updated).catch((err: unknown) => {
                console.error("Failed to unlink project:", err);
                if (!linkedProjectsRef.current.some((lp) => lp.projectId === targetProjectId)) {
                    linkedProjectsRef.current = [
                        ...linkedProjectsRef.current,
                        { projectId: targetProjectId, note: removedNote },
                    ];
                }
                setNoteDrafts((prev) => ({ ...prev, [targetProjectId]: removedNote }));
                lastSavedNotes.current[targetProjectId] = removedNote;
            });
        },
        [saveLinkedProjects],
    );

    return (
        <div>
            <div className="flex items-center justify-between">
                <span className="text-muted-foreground text-xs font-medium">Linked Projects</span>
                <Popover open={addPopoverOpen} onOpenChange={setAddPopoverOpen}>
                    <PopoverTrigger asChild>
                        <Button
                            variant="ghost"
                            size="icon-xs"
                            disabled={availableProjects.length === 0}
                            aria-label="Link a project">
                            <PenIcon name="plus" className="h-3 w-3" />
                        </Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-64 p-2" align="end">
                        <div className="max-h-48 space-y-0.5 overflow-y-auto">
                            {availableProjects.map((p) => (
                                <button
                                    key={p.id}
                                    type="button"
                                    className={popoverRow}
                                    onClick={() => handleAdd(p.id)}>
                                    {p.name}
                                </button>
                            ))}
                        </div>
                    </PopoverContent>
                </Popover>
            </div>
            {linkedProjects.length > 0 && (
                <div className="mt-2 space-y-2">
                    {linkedProjects.map((lp) => (
                        <div
                            key={lp.projectId}
                            className="border-border/50 bg-muted/30 rounded-md border px-2.5 py-2">
                            <div className="flex items-center justify-between gap-1">
                                <span className="text-secondary-foreground truncate text-sm font-medium">
                                    {resolvedNames[lp.projectId] ?? lp.projectId}
                                </span>
                                <Button
                                    variant="ghost"
                                    size="icon-xs"
                                    onClick={() => handleRemove(lp.projectId)}
                                    aria-label="Remove linked project">
                                    <PenIcon name="close" className="h-3 w-3" />
                                </Button>
                            </div>
                            <Input
                                value={noteDrafts[lp.projectId] ?? lp.note}
                                onChange={(e) =>
                                    setNoteDrafts((prev) => ({
                                        ...prev,
                                        [lp.projectId]: e.target.value,
                                    }))
                                }
                                placeholder="Relation note..."
                                className="mt-1"
                            />
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}

export { LinkedProjectsSection };
