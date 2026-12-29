import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import type { Scoped } from "@/lib/backend-scope";
import { branchTaskTitle, DEFAULT_AGENT_ACCOUNT_ID, isAgentType } from "@taskflow/shared";
import type { AgentLaunchOptions, FlowDefinition } from "@taskflow/shared";
import type { Project } from "@taskflow/shared";
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogFooter,
} from "@/components/ui/dialog";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { ExpandableTextarea } from "@/components/ui/expandable-textarea";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from "@/components/ui/collapsible";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import { AgentOptionsPanel } from "@/components/workspace/AgentOptionsPanel";
import { useAgentAvailability, isAgentAvailable } from "@/hooks/useAgentAvailability";
import { useBranches } from "@/hooks/useBranches";
import { useLastValue } from "@/hooks/useLastValue";
import type { DroppedTask } from "@/lib/dropped-task";
import { activeProjects, selectableProjectId } from "@/lib/project-visibility";
import { setUnsavedWork, unsavedId } from "@/lib/unsaved-work";
import { settingsFor } from "@/stores/settings-store";
import { BranchPicker } from "./BranchPicker";

export interface NewTaskSubmission {
    projectId: string;
    title?: string;
    description: string;
    worktree: boolean;
    /** Start on this existing branch instead of a new one. */
    branch?: string;
    parentId?: string;
    startWith?: "claude" | "codex" | "opencode" | "pi" | "kimi" | "antigravity";
    agentOptions?: AgentLaunchOptions;
    startWithFlowId?: string;
    initCommand?: string;
}

interface NewTaskDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    projects: Scoped<Project>[];
    /** The flows a task in this project can start with; a subtask's are its parent's. */
    flowsFor: (projectId: string) => FlowDefinition[];
    defaultProjectId?: string;
    parentId?: string | null;
    /** Fields to open with, when the dialog was opened by a drop. */
    prefill?: DroppedTask | null;
    /** An existing branch of the default project to open with. */
    branch?: string | null;
    /** Settles once the task exists; a rejection keeps the dialog open with its form. */
    onSubmit: (data: NewTaskSubmission) => Promise<void>;
}

const UNSAVED_ID = unsavedId({ kind: "new-task" });

/**
 * The options with their account dropped unless the machine knows it: an
 * account is the machine's own, and the launch fails on a machine without it.
 */
function withMachineAccount(
    options: AgentLaunchOptions | undefined,
    backendId: string | undefined,
): AgentLaunchOptions | undefined {
    if (options?.type !== "claude" && options?.type !== "codex") return options;
    const ref = options.account;
    if (ref === undefined || ref === DEFAULT_AGENT_ACCOUNT_ID) return options;
    const accounts = backendId ? settingsFor(backendId)?.[options.type].accounts : undefined;
    return accounts?.some((account) => account.id === ref || account.name === ref)
        ? options
        : { ...options, account: undefined };
}

export function NewTaskDialog({
    open,
    onOpenChange,
    projects,
    flowsFor,
    defaultProjectId,
    parentId,
    prefill,
    branch: requestedBranch = null,
    onSubmit,
}: NewTaskDialogProps) {
    // The owner forgets the parent along with closing, and the form fades out as it was.
    const isSubtask = useLastValue(open ? !!parentId : null) ?? !!parentId;
    const defaultSelection = isSubtask
        ? defaultProjectId
        : selectableProjectId(projects, defaultProjectId);
    const projectOptions = useMemo(() => activeProjects(projects), [projects]);
    const [projectId, setProjectId] = useState(defaultSelection ?? "");
    const [description, setDescription] = useState("");
    const [title, setTitle] = useState("");
    const [worktree, setWorktree] = useState(true);
    const [pickedBranch, setPickedBranch] = useState<string | null>(null);
    // The request named a branch: its field shows whatever the machine answers.
    const [openedWithBranch, setOpenedWithBranch] = useState(false);
    const [initCommand, setInitCommand] = useState("");
    const [expandedDescription, setExpandedDescription] = useState<string | null>(null);
    const [startWith, setStartWith] = useState("none");
    const [agentOptions, setAgentOptions] = useState<AgentLaunchOptions | undefined>(undefined);
    const [startWithFlowId, setStartWithFlowId] = useState("");
    const [agentOptionsOpen, setAgentOptionsOpen] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [submitError, setSubmitError] = useState<string | null>(null);
    const submission = useRef(0);
    const descriptionRef = useRef<HTMLTextAreaElement>(null);

    const resetForm = useCallback(() => {
        setDescription("");
        setTitle("");
        setWorktree(true);
        setPickedBranch(null);
        setOpenedWithBranch(false);
        setInitCommand("");
        setExpandedDescription(null);
        setStartWith("none");
        setAgentOptions(undefined);
        setStartWithFlowId("");
        setAgentOptionsOpen(false);
        setSubmitError(null);
    }, []);

    // Seeded on the false -> true edge only, and never afterwards.
    //
    // `handleOpenChange` cannot do this: it runs only when Radix drives the
    // dialog, and a drop opens it by flipping the store, which changes `open`
    // without that handler firing. Keying off the edge rather than off `open`
    // also means a re-render carrying an equal-but-new `prefill` object cannot
    // overwrite what the user has since typed.
    //
    // The project is seeded on that edge too. While the form is open a later
    // default (the active task moved, say by an earlier create settling) must
    // not move a project already chosen; it only fills an empty picker, such
    // as one opened before the projects arrived.
    const wasOpen = useRef(false);
    useEffect(() => {
        if (open && wasOpen.current && defaultSelection) {
            setProjectId((current) => current || defaultSelection);
        }
        if (open && !wasOpen.current) {
            setProjectId(defaultSelection ?? "");
            if (prefill?.title !== undefined) setTitle(prefill.title);
            if (prefill?.description !== undefined) setDescription(prefill.description);
            if (requestedBranch && defaultSelection) {
                setPickedBranch(requestedBranch);
                setOpenedWithBranch(true);
            }
        }
        if (!open && wasOpen.current) {
            // A create still in flight now belongs to a closed form: its
            // reply must not close or clear the next draft.
            submission.current += 1;
            setSubmitting(false);
            // Not in the close handler: the dialog fades out with what it showed last.
            resetForm();
        }
        wasOpen.current = open;
    }, [open, prefill, requestedBranch, defaultSelection, resetForm]);

    // The text is only here, so a restart would lose it. Runs on every edit.
    useEffect(() => {
        const texts = [title, description, initCommand, expandedDescription ?? ""];
        const hasText = open && texts.some((text) => text.trim() !== "");
        setUnsavedWork(UNSAVED_ID, hasText ? "New task" : null);
    }, [open, title, description, initCommand, expandedDescription]);
    useEffect(() => () => setUnsavedWork(UNSAVED_ID, null), []);

    // The machine the task will run on: its installed agents are the ones on offer.
    const project = projects.find((candidate) => candidate.id === projectId) ?? null;
    const agents = useAgentAvailability(project?.backendId ?? null);
    const branches = useBranches(open && !isSubtask ? project : null);
    // While the form fades out it keeps the field it had.
    const branchesView = useLastValue(open ? branches : null) ?? branches;
    const usesWorktree = !isSubtask && worktree;
    // Always sent when picked: without it the machine would make a new branch.
    const branch = usesWorktree ? pickedBranch : null;
    const hasBranchField =
        usesWorktree &&
        (branch !== null ||
            openedWithBranch ||
            (branchesView.status === "ready" && branchesView.result?.isGitRepo === true));
    const claudeAvailable = isAgentAvailable(agents, "claude");
    const codexAvailable = isAgentAvailable(agents, "codex");
    const opencodeAvailable = isAgentAvailable(agents, "opencode");
    const piAvailable = isAgentAvailable(agents, "pi");
    const kimiAvailable = isAgentAvailable(agents, "kimi");
    const antigravityAvailable = isAgentAvailable(agents, "antigravity");

    const getProjectDefaultInitCommand = useCallback(
        (targetProjectId: string) =>
            projects.find((project) => project.id === targetProjectId)?.defaultInitCommand ?? "",
        [projects],
    );

    const handleProjectChange = useCallback(
        (nextProjectId: string) => {
            const backendOf = (id: string) => projects.find((p) => p.id === id)?.backendId;
            const nextBackendId = backendOf(nextProjectId);
            if (nextBackendId !== backendOf(projectId)) {
                setAgentOptions((current) => withMachineAccount(current, nextBackendId));
            }
            setProjectId(nextProjectId);
            setInitCommand("");
            setPickedBranch(null);
            setOpenedWithBranch(false);
        },
        [projects, projectId],
    );

    const handleStartWithChange = useCallback(
        (value: string) => {
            if (isAgentType(value) && !isAgentAvailable(agents, value)) return;
            setStartWith(value);
            if (!isAgentType(value)) setAgentOptions(undefined);
            if (value !== "flow") setStartWithFlowId("");
        },
        [agents],
    );

    const handleOpenChange = useCallback(
        (nextOpen: boolean) => {
            if (nextOpen) {
                const nextProjectId = defaultSelection ?? "";
                setProjectId(nextProjectId);
                setInitCommand("");
            }
            onOpenChange(nextOpen);
        },
        [defaultSelection, onOpenChange],
    );

    const flows = useMemo(() => flowsFor(projectId), [flowsFor, projectId]);
    // Changing the project can take the chosen flow, or every flow, out of
    // reach, or move the task to a machine without the chosen agent.
    const flowId = flows.some((f) => f.id === startWithFlowId) ? startWithFlowId : "";
    const startWithChoice =
        (startWith === "flow" && flows.length === 0) ||
        (isAgentType(startWith) && !isAgentAvailable(agents, startWith))
            ? "none"
            : startWith;
    const hasFlowSelection = startWithChoice !== "flow" || flowId !== "";
    const canSubmit =
        !submitting &&
        (isSubtask || projectId !== "") &&
        (description.trim() !== "" || branch !== null) &&
        hasFlowSelection;
    const defaultInitCommandPlaceholder = getProjectDefaultInitCommand(projectId) || "bun install";

    const handleSubmit = useCallback(async () => {
        if (!canSubmit) return;
        const current = ++submission.current;
        setSubmitting(true);
        setSubmitError(null);
        try {
            await onSubmit({
                projectId,
                title: title.trim() || undefined,
                description: description.trim(),
                worktree: isSubtask ? false : worktree,
                branch: branch ?? undefined,
                parentId: parentId ?? undefined,
                startWith: isAgentType(startWithChoice) ? startWithChoice : undefined,
                agentOptions: isAgentType(startWithChoice) ? agentOptions : undefined,
                startWithFlowId: startWithChoice === "flow" && flowId ? flowId : undefined,
                initCommand: worktree ? initCommand.trim() : undefined,
            });
        } catch (err) {
            // The draft stays for a retry once the machine answers again.
            if (current === submission.current) {
                setSubmitError(err instanceof Error ? err.message : "Failed to create task");
                setSubmitting(false);
            }
            return;
        }
        if (current !== submission.current) return;
        setSubmitting(false);
        onOpenChange(false);
    }, [
        canSubmit,
        projectId,
        title,
        description,
        worktree,
        branch,
        isSubtask,
        parentId,
        agentOptions,
        startWithChoice,
        flowId,
        initCommand,
        onSubmit,
        onOpenChange,
    ]);

    const handleKeyDown = useCallback(
        (e: React.KeyboardEvent) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && canSubmit) {
                e.preventDefault();
                void handleSubmit();
            }
        },
        [canSubmit, handleSubmit],
    );

    const handleOpenAutoFocus = useCallback((e: Event) => {
        e.preventDefault();
        descriptionRef.current?.focus();
    }, []);

    return (
        <Dialog open={open} onOpenChange={handleOpenChange}>
            <DialogContent onKeyDown={handleKeyDown} onOpenAutoFocus={handleOpenAutoFocus}>
                <DialogHeader>
                    <DialogTitle>{isSubtask ? "New Subtask" : "New Task"}</DialogTitle>
                </DialogHeader>

                <div className="-mx-1 flex max-h-[calc(100vh-11rem)] flex-col gap-4 overflow-y-auto px-1">
                    {!isSubtask && (
                        <div className="flex flex-col gap-1.5">
                            <Label htmlFor="new-task-project">Project</Label>
                            <Select value={projectId} onValueChange={handleProjectChange}>
                                <SelectTrigger id="new-task-project" className="w-full">
                                    <SelectValue placeholder="Select a project" />
                                </SelectTrigger>
                                <SelectContent>
                                    {projectOptions.map((p) => (
                                        <SelectItem key={p.id} value={p.id}>
                                            {p.name}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                    )}

                    <div className="flex flex-col gap-1.5">
                        <Label htmlFor="new-task-description">Description</Label>
                        <ExpandableTextarea
                            id="new-task-description"
                            ref={descriptionRef}
                            placeholder="Describe what this task should accomplish..."
                            value={description}
                            onChange={(e) => setDescription(e.target.value)}
                            className="max-h-40 min-h-20"
                            dialogTitle="Task Description"
                            onExpandedEdit={setExpandedDescription}
                        />
                    </div>

                    <div className="flex flex-col gap-1.5">
                        <div className="flex items-center gap-1.5">
                            <Label htmlFor="new-task-title">Title</Label>
                            <Tooltip>
                                <TooltipTrigger>
                                    <PenIcon
                                        name="info"
                                        className="text-ansi-comment h-3 w-3 shrink-0"
                                    />
                                </TooltipTrigger>
                                <TooltipContent side="top">
                                    {branch
                                        ? "Optional — the branch's name when empty"
                                        : "Optional — auto-generated from description"}
                                </TooltipContent>
                            </Tooltip>
                        </div>
                        <Input
                            id="new-task-title"
                            placeholder={branch ? branchTaskTitle(branch) : "Short task name..."}
                            value={title}
                            onChange={(e) => setTitle(e.target.value)}
                        />
                    </div>

                    {!isSubtask && (
                        <div className="flex items-center gap-2">
                            <Switch
                                id="new-task-worktree"
                                checked={worktree}
                                onCheckedChange={setWorktree}
                            />
                            <Label htmlFor="new-task-worktree" className="cursor-pointer">
                                Use git worktree
                            </Label>
                        </div>
                    )}

                    {hasBranchField && (
                        <div className="flex flex-col gap-1.5">
                            <Label htmlFor="new-task-branch">Branch</Label>
                            <BranchPicker
                                id="new-task-branch"
                                view={branchesView}
                                value={pickedBranch}
                                onChange={setPickedBranch}
                            />
                        </div>
                    )}

                    {!isSubtask && worktree && (
                        <div className="flex flex-col gap-1.5">
                            <div className="flex items-center gap-1.5">
                                <Label htmlFor="new-task-init-command">Init command</Label>
                                <Tooltip>
                                    <TooltipTrigger>
                                        <PenIcon
                                            name="info"
                                            className="text-ansi-comment h-3 w-3 shrink-0"
                                        />
                                    </TooltipTrigger>
                                    <TooltipContent side="top">
                                        Optional — project default runs when empty
                                    </TooltipContent>
                                </Tooltip>
                            </div>
                            <Input
                                id="new-task-init-command"
                                placeholder={defaultInitCommandPlaceholder}
                                value={initCommand}
                                onChange={(e) => setInitCommand(e.target.value)}
                            />
                        </div>
                    )}

                    <div className="flex flex-col gap-1.5">
                        <Label htmlFor="new-task-start-with">Start immediately with</Label>
                        <Select value={startWithChoice} onValueChange={handleStartWithChange}>
                            <SelectTrigger id="new-task-start-with" className="w-full">
                                <SelectValue placeholder="Don't start" />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value="none">Don't start</SelectItem>
                                <SelectItem value="claude" disabled={!claudeAvailable}>
                                    Claude Code{!claudeAvailable ? " (not installed)" : ""}
                                </SelectItem>
                                <SelectItem value="codex" disabled={!codexAvailable}>
                                    Codex{!codexAvailable ? " (not installed)" : ""}
                                </SelectItem>
                                <SelectItem value="opencode" disabled={!opencodeAvailable}>
                                    OpenCode{!opencodeAvailable ? " (not installed)" : ""}
                                </SelectItem>
                                <SelectItem value="pi" disabled={!piAvailable}>
                                    Pi{!piAvailable ? " (not installed)" : ""}
                                </SelectItem>
                                <SelectItem value="kimi" disabled={!kimiAvailable}>
                                    Kimi{!kimiAvailable ? " (not installed)" : ""}
                                </SelectItem>
                                <SelectItem value="antigravity" disabled={!antigravityAvailable}>
                                    Antigravity{!antigravityAvailable ? " (not installed)" : ""}
                                </SelectItem>
                                {flows.length > 0 && <SelectItem value="flow">Flow</SelectItem>}
                            </SelectContent>
                        </Select>
                    </div>

                    {startWith === "flow" && flows.length > 0 && (
                        <div className="flex flex-col gap-1.5">
                            <div className="flex items-center gap-1.5">
                                <Label htmlFor="new-task-flow">Flow</Label>
                                <Tooltip>
                                    <TooltipTrigger>
                                        <PenIcon
                                            name="info"
                                            className="text-ansi-comment h-3 w-3 shrink-0"
                                        />
                                    </TooltipTrigger>
                                    <TooltipContent side="top">
                                        Starts immediately after task creation
                                    </TooltipContent>
                                </Tooltip>
                            </div>
                            <Select value={flowId} onValueChange={setStartWithFlowId}>
                                <SelectTrigger id="new-task-flow" className="w-full">
                                    <SelectValue placeholder="Select a flow" />
                                </SelectTrigger>
                                <SelectContent>
                                    {flows.map((f) => (
                                        <SelectItem key={f.id} value={f.id}>
                                            {f.name}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                    )}

                    {isAgentType(startWithChoice) && (
                        <Collapsible open={agentOptionsOpen} onOpenChange={setAgentOptionsOpen}>
                            <CollapsibleTrigger className="text-ansi-comment hover:text-foreground flex w-full items-center gap-1 text-xs transition-colors">
                                <PenIcon
                                    name="chevron"
                                    className={`size-[13px] transition-transform ${agentOptionsOpen ? "rotate-90" : ""}`}
                                />
                                Agent Options
                            </CollapsibleTrigger>
                            <CollapsibleContent>
                                <div className="border-foreground/11 mt-1.5 rounded-md border p-3">
                                    <AgentOptionsPanel
                                        projectId={projectId}
                                        backendId={
                                            projects.find((p) => p.id === projectId)?.backendId
                                        }
                                        agentType={startWithChoice}
                                        value={agentOptions}
                                        onChange={setAgentOptions}
                                    />
                                </div>
                            </CollapsibleContent>
                        </Collapsible>
                    )}
                </div>

                {submitError && <p className="text-destructive-text text-xs">{submitError}</p>}

                <DialogFooter>
                    <Button variant="secondary" size="sm" onClick={() => handleOpenChange(false)}>
                        Cancel
                    </Button>
                    <Button size="sm" onClick={() => void handleSubmit()} disabled={!canSubmit}>
                        {isSubtask ? "Create Subtask" : "Create Task"}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
