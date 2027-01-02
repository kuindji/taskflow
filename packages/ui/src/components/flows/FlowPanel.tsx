import { useState, useCallback } from "react";
import type { FlowActionState } from "@taskflow/shared";
import { latestArtifactsByType } from "@taskflow/shared";
import { useFlowStore } from "@/stores/flow-store";
import { useSessionStore } from "@/stores/session-store";
import { originFor } from "@/lib/connection-registry";
import { Button } from "@/components/ui/button";
import { Toolbar } from "@/components/ui/toolbar";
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
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { TruncatedText } from "@/components/ui/truncated-text";
import {
    getTaskWorkspaceKey,
    getProjectWorkspaceKey,
    MASTER_WORKSPACE_KEY,
} from "@/hooks/useActiveWorkspace";
import { useLastValue } from "@/hooks/useLastValue";

interface FlowPanelProps {
    ownerId: string;
    /** The machine the run is on; every control goes there. */
    backendId: string;
    onClose: () => void;
}

function FlowPanel({ ownerId, backendId, onClose }: FlowPanelProps) {
    const run = useFlowStore((s) => s.activeRuns[ownerId]);
    const flows = useFlowStore((s) => s.flows);
    const actions = useFlowStore((s) => s.actions);
    const [rerunConfirm, setRerunConfirm] = useState<{ index: number; name: string } | null>(null);
    const shownRerun = useLastValue(rerunConfirm);

    const handlePause = useCallback(() => {
        if (!run) return;
        void useFlowStore.getState().pauseFlow(backendId, ownerId, run.flowId);
    }, [backendId, ownerId, run]);

    const handleResume = useCallback(() => {
        if (!run) return;
        void useFlowStore.getState().resumeFlow(backendId, ownerId, run.flowId);
    }, [backendId, ownerId, run]);

    const handleStop = useCallback(() => {
        if (!run) return;
        void useFlowStore.getState().stopFlow(backendId, ownerId, run.flowId);
    }, [backendId, ownerId, run]);

    const handleSkip = useCallback(
        (e: React.MouseEvent) => {
            if (!run) return;
            e.stopPropagation();
            void useFlowStore.getState().skipAction(backendId, ownerId, run.flowId);
        },
        [backendId, ownerId, run],
    );

    if (!run) return null;

    const flowDef = flows.find((f) => f.id === run.flowId);
    const flowName = flowDef?.name ?? "Flow";

    // The run carries one artifact per (action, type); show one row per type so a
    // label written by a later action replaces the earlier action's value on screen,
    // matching what `taskflow-cli artifact get <type>` hands back.
    const visibleArtifacts = latestArtifactsByType(run.artifacts);

    const workspaceKey = run.taskId
        ? getTaskWorkspaceKey(run.taskId)
        : run.projectId
          ? getProjectWorkspaceKey(run.projectId)
          : run.master
            ? MASTER_WORKSPACE_KEY
            : null;

    // Rows follow the run's own order; the definition may have been reordered or
    // edited since, so entries are looked up by id, never by position.
    const entryFor = (state: FlowActionState) =>
        flowDef?.actions.find((entry) => entry.id === state.actionEntryId);

    const getActionName = (state: FlowActionState, index: number): string => {
        const entry = entryFor(state);
        if (!entry) return `Action ${index + 1}`;
        if (entry.label) return entry.label;
        if ("inline" in entry && entry.inline) return entry.inline.name;
        if ("actionId" in entry && entry.actionId) {
            return (
                actions.find((action) => action.id === entry.actionId)?.name ??
                `Action ${index + 1}`
            );
        }
        return `Action ${index + 1}`;
    };

    const getActionSessionType = (state: FlowActionState): string => {
        const entry = entryFor(state);
        if (!entry) return "agent";
        if ("inline" in entry && entry.inline) return entry.inline.sessionType;
        if ("actionId" in entry && entry.actionId) {
            return actions.find((action) => action.id === entry.actionId)?.sessionType ?? "agent";
        }
        return "agent";
    };

    const handleActionClick = (action: FlowActionState) => {
        if (!action.sessionId || !workspaceKey) return;
        const sessionStore = useSessionStore.getState();
        const tabs = sessionStore.getTabs(workspaceKey);
        const tab = tabs.find((t) => t.sessionId === action.sessionId);
        if (tab) {
            sessionStore.setActiveTab(workspaceKey, tab.id);
        }
    };

    const handleRerun = (e: React.MouseEvent, index: number) => {
        e.stopPropagation();
        setRerunConfirm({ index, name: getActionName(run.actions[index], index) });
    };

    const confirmRerun = () => {
        if (!rerunConfirm) return;
        void useFlowStore
            .getState()
            .jumpToAction(backendId, ownerId, run.flowId, rerunConfirm.index);
        setRerunConfirm(null);
    };

    const statusIcon = (status: FlowActionState["status"]) => {
        switch (status) {
            case "completed":
                return <PenIcon name="check" className="h-3 w-3 text-green-400" />;
            case "running":
                return <PenIcon name="spinner" className="h-3 w-3 animate-spin text-blue-400" />;
            case "failed":
                return <PenIcon name="close" className="h-3 w-3 text-red-400" />;
            case "skipped":
                return <PenIcon name="skip" className="text-muted-foreground h-3 w-3" />;
            default:
                return null;
        }
    };

    const isFlowDone = run.status === "completed" || run.status === "failed";
    const waitingForInterruptedSession =
        run.status === "paused" &&
        run.actions[run.currentActionIndex]?.status === "running" &&
        Boolean(run.actions[run.currentActionIndex]?.sessionId);

    return (
        <div className="flex h-full flex-col">
            {/* Header */}
            <Toolbar className="justify-between">
                <div className="ml-2 flex min-w-0 items-center gap-1.5">
                    <TruncatedText tooltip tooltipSide="bottom" className="text-xs font-medium">
                        {flowName}
                    </TruncatedText>
                    {/* A wrap resets every step at once; without a visible counter
                        that reads as the panel glitching rather than looping. */}
                    {run.loop && (
                        <span className="text-muted-foreground flex shrink-0 items-center gap-1 text-[10px]">
                            <PenIcon name="repeat" className="h-2.5 w-2.5" />
                            Iteration {run.iteration ?? 1}
                        </span>
                    )}
                </div>
                <div className="flex items-center gap-1">
                    {run.status === "running" && (
                        <Button
                            variant="ghost"
                            size="icon-2xs"
                            onClick={handlePause}
                            tooltip="Pause"
                            tooltipSide="bottom">
                            <PenIcon name="pause" className="h-2 w-2" />
                        </Button>
                    )}
                    {run.status === "paused" && (
                        <Button
                            variant="ghost"
                            size="icon-2xs"
                            disabled={waitingForInterruptedSession}
                            onClick={handleResume}
                            tooltip={
                                waitingForInterruptedSession
                                    ? "Resume the interrupted terminal session"
                                    : "Resume"
                            }
                            tooltipSide="bottom">
                            <PenIcon name="play" className="h-2 w-2" />
                        </Button>
                    )}
                    {(run.status === "running" || run.status === "paused") && (
                        <Button
                            variant="ghost"
                            size="icon-2xs"
                            // Stopping a loop is its normal ending, not an error
                            // (the runner ends it as completed) — so no red.
                            className={run.loop ? undefined : "text-destructive-text"}
                            onClick={handleStop}
                            aria-label={run.loop ? "Finish loop" : "Stop"}
                            tooltip={run.loop ? "Finish loop" : "Stop"}
                            tooltipSide="bottom">
                            <PenIcon name="stop" className="h-2 w-2" />
                        </Button>
                    )}
                    <Button
                        variant="ghost"
                        size="icon-xs"
                        onClick={onClose}
                        disabled={run.status === "running" || run.status === "paused"}
                        tooltip="Close"
                        tooltipSide="bottom">
                        <PenIcon name="close" className="h-3 w-3" />
                    </Button>
                </div>
            </Toolbar>

            {/* Action list */}
            <div className="flex-1 space-y-0.5 overflow-y-auto p-2">
                {run.actions.map((action, i) => (
                    <div
                        key={action.actionEntryId}
                        role="button"
                        tabIndex={0}
                        className={`flex items-center gap-2 rounded px-2 py-1 text-xs ${
                            action.sessionId && workspaceKey ? "cursor-pointer" : ""
                        } ${
                            action.status === "running"
                                ? "border border-blue-800/50 bg-blue-950/40"
                                : ""
                        } ${action.status === "completed" ? "bg-green-950/20" : ""} ${
                            action.status === "failed" ? "bg-red-950/20" : ""
                        } ${
                            action.status === "pending" || action.status === "skipped"
                                ? "opacity-50"
                                : ""
                        }`}
                        onClick={() => handleActionClick(action)}
                        onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                handleActionClick(action);
                            }
                        }}>
                        <div className="flex h-5 w-5 shrink-0 items-center justify-center">
                            {action.status === "pending" ? (
                                <span className="text-muted-foreground">{i + 1}</span>
                            ) : (
                                statusIcon(action.status)
                            )}
                        </div>
                        <div className="min-w-0 flex-1">
                            <div className="truncate">{getActionName(action, i)}</div>
                            <div className="text-muted-foreground text-[10px]">
                                {getActionSessionType(action)}
                            </div>
                        </div>
                        {action.status === "running" && run.status === "running" && (
                            <Button
                                variant="ghost"
                                size="icon-2xs"
                                onClick={handleSkip}
                                tooltip="Skip"
                                tooltipSide="left">
                                <PenIcon name="skip" className="h-2 w-2" />
                            </Button>
                        )}
                        {isFlowDone &&
                            (action.status === "completed" || action.status === "failed") && (
                                <Button
                                    variant="ghost"
                                    size="icon-2xs"
                                    onClick={(e) => handleRerun(e, i)}
                                    aria-label="Re-run"
                                    tooltip="Re-run"
                                    tooltipSide="left">
                                    <PenIcon name="reset" className="h-2 w-2" />
                                </Button>
                            )}
                    </div>
                ))}
            </div>

            {/* Artifacts */}
            {visibleArtifacts.length > 0 && (
                <div className="border-border border-t px-3 py-2">
                    <div className="text-muted-foreground mb-1 text-[10px] uppercase">
                        Artifacts
                    </div>
                    {visibleArtifacts.map((a) => (
                        <div
                            key={`${a.actionEntryId}-${a.createdAt}`}
                            className="flex items-center gap-2 text-xs">
                            <span className="text-blue-400">&bull;</span>
                            <span>{a.type}</span>
                            <span className="text-muted-foreground min-w-0 flex-1 truncate text-[10px]">
                                {a.path ?? a.text?.slice(0, 40)}
                            </span>
                            {window.taskflow?.saveArtifact && (
                                <Button
                                    variant="ghost"
                                    size="icon-2xs"
                                    tooltip="Download"
                                    tooltipSide="left"
                                    onClick={() => {
                                        if (a.path === undefined) {
                                            void window.taskflow?.saveArtifact({
                                                text: a.text,
                                                defaultName: `${a.type}.txt`,
                                            });
                                            return;
                                        }
                                        // The file is on the run's machine: fetch it from
                                        // that backend, not from this machine's disk.
                                        const origin = originFor(backendId);
                                        if (!origin) return;
                                        const segments = [ownerId, run.flowId, a.type]
                                            .map(encodeURIComponent)
                                            .join("/");
                                        void window.taskflow?.saveArtifact({
                                            url: `${origin}/api/flow/artifact/${segments}/raw`,
                                            defaultName: a.path.split("/").pop() || a.type,
                                        });
                                    }}>
                                    <PenIcon name="download" className="h-2.5 w-2.5" />
                                </Button>
                            )}
                        </div>
                    ))}
                </div>
            )}

            {/* Re-run confirmation dialog */}
            <AlertDialog
                open={!!rerunConfirm}
                onOpenChange={(open) => !open && setRerunConfirm(null)}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>Re-run action?</AlertDialogTitle>
                        <AlertDialogDescription>
                            Re-run action &quot;{shownRerun?.name}&quot;? This will reset all
                            subsequent actions.
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <AlertDialogAction onClick={confirmRerun}>Re-run</AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </div>
    );
}

export { FlowPanel };
