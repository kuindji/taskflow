import { useMemo, useRef, useState } from "react";
import { attentionReasonText, shortElapsed } from "@taskflow/shared";
import { useSdkSessionStore, useSettledList } from "@taskflow/session-ui/core";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { StatusDot } from "@/components/ui/status-dot";
import { AGENT_META } from "@/components/workspace/tab-constants";
import { MASTER_WORKSPACE_KEY } from "@/hooks/useActiveWorkspace";
import { useLiveBackendIds } from "@/hooks/useLiveBackendIds";
import { useMinuteClock } from "@/hooks/useMinuteClock";
import { openSession } from "@/lib/open-session";
import { cn } from "@/lib/utils";
import { useBackendStore } from "@/stores/backend-store";
import { useProjectStore } from "@/stores/project-store";
import { useSessionStore } from "@/stores/session-store";
import { useTaskStore } from "@/stores/task-store";
import { AttentionApproval } from "./AttentionApproval";
import { buildAttentionRows, type AttentionRow } from "./attention-rows";

function useAttentionRows(): AttentionRow[] {
    const projects = useProjectStore((s) => s.projects);
    const tasks = useTaskStore((s) => s.tasks);
    const masterLeft = useSessionStore((s) => s.tabsByWorkspace[MASTER_WORKSPACE_KEY]);
    const masterRight = useSessionStore((s) => s.tabsByWorkspace[`${MASTER_WORKSPACE_KEY}:right`]);
    const sessionStatus = useSessionStore((s) => s.sessionStatus);
    const pending = useSessionStore((s) => s.pendingRequestsBySession);
    const outcomes = useSessionStore((s) => s.sdkOutcomes);
    const unsentSince = useSdkSessionStore((s) => s.unsentSinceBySession);
    const machines = useBackendStore((s) => s.machines);
    const primaryId = useBackendStore((s) => s.primaryId);
    const liveIds = useLiveBackendIds();
    return useMemo(
        () =>
            buildAttentionRows({
                projects,
                tasks,
                masterTabs: [...(masterLeft ?? []), ...(masterRight ?? [])],
                primaryId,
                liveIds,
                machines,
                sessionStatus,
                pending,
                outcomes,
                unsentSince,
            }),
        [
            projects,
            tasks,
            masterLeft,
            masterRight,
            primaryId,
            liveIds,
            machines,
            sessionStatus,
            pending,
            outcomes,
            unsentSince,
        ],
    );
}

function AttentionList({ rows, onOpened }: { rows: AttentionRow[]; onOpened: () => void }) {
    const now = useMinuteClock();
    const isSettled = useSettledList(
        rows.map((row) => `${row.sessionId}:${row.attention.approval?.requestId ?? ""}`).join(),
    );
    if (rows.length === 0) {
        return (
            <div className="text-ansi-comment px-3 py-4 text-sm">Nothing needs you right now.</div>
        );
    }
    return (
        <div className="max-h-[min(30rem,65vh)] overflow-y-auto">
            {rows.map((row) => {
                const { reason, since, approval } = row.attention;
                const { icon: AgentIcon, colorClass } = AGENT_META[row.type];
                const isRequest = reason !== "finished" && reason !== "unsent";
                return (
                    <div
                        key={`${row.backendId}:${row.sessionId}`}
                        className="[-webkit-app-region:no-drag]">
                        <button
                            type="button"
                            data-attention-row=""
                            onClick={() => {
                                openSession(row.backendId, row.owner, row.sessionId);
                                onOpened();
                            }}
                            className="hover:bg-muted focus-visible:ring-ring flex w-full items-start gap-2 px-3 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset">
                            {reason === "unsent" ? (
                                // The chat's own status doesn't change.
                                <PenIcon
                                    name="edit"
                                    className="text-ansi-comment mt-1.5 h-2 w-2 shrink-0"
                                />
                            ) : (
                                <StatusDot
                                    status={isRequest ? "input" : "attention"}
                                    className="mt-1.5"
                                />
                            )}
                            <span className="min-w-0 flex-1">
                                <span className="flex items-center gap-1.5">
                                    <span className={cn("shrink-0", colorClass)}>
                                        <AgentIcon className="h-3.5 w-3.5" />
                                    </span>
                                    <span className="text-foreground min-w-0 flex-1 truncate text-sm">
                                        {row.label}
                                    </span>
                                    {since !== null && (
                                        <span className="text-ansi-comment shrink-0 text-xs tabular-nums">
                                            {shortElapsed(since, now)}
                                        </span>
                                    )}
                                </span>
                                <span
                                    className="text-ansi-comment mt-0.5 block truncate text-xs"
                                    title={row.place}>
                                    {row.place}
                                </span>
                                <span
                                    className={cn(
                                        "mt-0.5 block text-xs break-words",
                                        isRequest ? "text-warning" : "text-ansi-comment",
                                    )}>
                                    {attentionReasonText(reason)}
                                    {approval && ` · ${approval.title}`}
                                </span>
                            </span>
                        </button>
                        {approval && (
                            <AttentionApproval
                                key={approval.requestId}
                                backendId={row.backendId}
                                request={approval}
                                isSettled={isSettled}
                            />
                        )}
                    </div>
                );
            })}
        </div>
    );
}

/** The chats that wait on the owner, next to the notifications bell. */
export function AttentionButton() {
    const [open, setOpen] = useState(false);
    const openedChat = useRef(false);
    const rows = useAttentionRows();

    const handleOpened = () => {
        openedChat.current = true;
        setOpen(false);
    };

    // Stays while open, so the last chat leaving the list doesn't pull the popup's anchor away.
    if (rows.length === 0 && !open) return null;

    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label="Attention"
                    tooltip="Attention"
                    tooltipSide="right"
                    className="relative [-webkit-app-region:no-drag]">
                    <PenIcon name="attention" className="h-3.5 w-3.5" />
                    {rows.length > 0 && (
                        <span className="bg-warning text-warning-foreground absolute -top-0.5 -right-0.5 flex h-3 min-w-3 items-center justify-center rounded-full px-0.5 text-[8px] font-medium">
                            {rows.length}
                        </span>
                    )}
                </Button>
            </PopoverTrigger>
            <PopoverContent
                side="right"
                align="end"
                sideOffset={8}
                className="w-80 p-0"
                onCloseAutoFocus={(event) => {
                    // Focus on the button opens its tooltip, and an overlay keeps the opened chat
                    // from being marked as seen.
                    if (openedChat.current) event.preventDefault();
                    openedChat.current = false;
                }}>
                <div className="border-border border-b px-3 py-2">
                    <span className="text-sm font-medium">Attention</span>
                </div>
                <AttentionList rows={rows} onOpened={handleOpened} />
            </PopoverContent>
        </Popover>
    );
}
