import { useMemo } from "react";
import { chatAge } from "@taskflow/shared";
import { SELECTED_ROW } from "@taskflow/session-ui";
import { useSettledList } from "@taskflow/session-ui/core";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { KeyBadge } from "@/components/ui/key-badge";
import { StatusDot } from "@/components/ui/status-dot";
import { AGENT_META } from "@/components/workspace/tab-constants";
import { useActiveWorkspace } from "@/hooks/useActiveWorkspace";
import { useMinuteClock } from "@/hooks/useMinuteClock";
import { openSession } from "@/lib/open-session";
import { cn } from "@/lib/utils";
import { useDiffStore } from "@/stores/diff-store";
import { frontTab, withoutClosing } from "@/stores/session-helpers";
import { useSessionStore } from "@/stores/session-store";
import { focusedPaneKey, useUIStore } from "@/stores/ui-store";
import { AttentionApproval } from "./AttentionApproval";
import { buildChatRows, type ChatRow } from "./chat-rows";
import { useChatListNavigation } from "./hooks/useChatListNavigation";
import { useOpenChatSources } from "./hooks/useOpenChatSources";
import { sidebarRowVariants } from "./row-variants";

/** The time, branch and state of a row. */
const SMALL_TEXT = "text-[11px] leading-4";

/** The session in front in the focused pane of the open workspace. */
function useFrontSessionId(): string | null {
    const { workspaceKey } = useActiveWorkspace();
    const paneKey = useUIStore(() => (workspaceKey === null ? null : focusedPaneKey(workspaceKey)));
    const tabs = useSessionStore((s) =>
        paneKey === null ? undefined : s.tabsByWorkspace[paneKey],
    );
    const activeTabId = useSessionStore((s) =>
        paneKey === null ? undefined : s.activeTabByWorkspace[paneKey],
    );
    const closingTabs = useSessionStore((s) => s.closingTabs);
    const shown = withoutClosing(tabs ?? [], closingTabs);
    return frontTab(shown, closingTabs, activeTabId)?.sessionId ?? null;
}

const openRow = (row: ChatRow) => {
    openSession(row.backendId, row.owner, row.sessionId);
};

/** Every open chat, the most urgent first: what the sidebar lists in its chat view. */
export function ChatList() {
    const sources = useOpenChatSources();
    const branchByTarget = useDiffStore((s) => s.branchByProject);
    const groups = useMemo(
        () => buildChatRows({ ...sources, branchByTarget }),
        [sources, branchByTarget],
    );
    const rows = useMemo(() => groups.flatMap((group) => group.rows), [groups]);
    const frontSessionId = useFrontSessionId();
    const showBadges = useUIStore((s) => s.cmdHeld && s.focusedPanel === "sidebar");
    const now = useMinuteClock();
    const isSettled = useSettledList(
        rows.map((row) => `${row.sessionId}:${row.attention?.approval?.requestId ?? ""}`).join(),
    );
    useChatListNavigation(rows, frontSessionId, openRow);

    if (rows.length === 0) {
        return <div className="text-muted-foreground p-3 text-sm">No open chats.</div>;
    }
    return groups.map((group) => (
        <section key={group.id} aria-label={group.title}>
            <h2 className="text-muted-foreground m-0 flex justify-between px-4.5 pt-3 pb-1.5 text-xs font-semibold">
                <span>{group.title}</span>
                <span className="tabular-nums">{group.rows.length}</span>
            </h2>
            {/* The whole sidebar drags the window; the rows and the gaps between them don't. */}
            <div className="flex flex-col gap-2 px-2 [-webkit-app-region:no-drag]">
                {group.rows.map((row) => {
                    const index = rows.indexOf(row);
                    return (
                        <ChatListRow
                            key={`${row.backendId}:${row.sessionId}`}
                            row={row}
                            now={now}
                            isOpen={row.sessionId === frontSessionId}
                            keyBadgeNumber={showBadges && index < 9 ? index + 1 : null}
                            isSettled={isSettled}
                        />
                    );
                })}
            </div>
        </section>
    ));
}

function ChatListRow({
    row,
    now,
    isOpen,
    keyBadgeNumber,
    isSettled,
}: {
    row: ChatRow;
    now: Date;
    isOpen: boolean;
    keyBadgeNumber: number | null;
    isSettled: () => boolean;
}) {
    const { state, machine, project, task, branch } = row;
    const { icon: AgentIcon } = AGENT_META[row.type];
    const approval = row.attention?.approval;
    const age = chatAge(row.createdAt, now);
    const isRequest = state.group === "needs-you";
    const place = task === null ? project : `${project} / ${task}`;
    return (
        <div className="bg-card rounded-lg">
            <div className={cn("rounded-lg", isOpen ? SELECTED_ROW : sidebarRowVariants(), "p-0")}>
                <button
                    type="button"
                    data-chat-row=""
                    aria-current={isOpen}
                    onClick={() => openRow(row)}
                    className="focus-visible:ring-ring relative flex w-full cursor-pointer items-start gap-2 rounded-lg px-3 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset">
                    <span className="flex h-4.5 shrink-0 items-center gap-1.5">
                        {state.group === "unsent" ? (
                            <PenIcon name="edit" className="text-ansi-comment h-2 w-2 shrink-0" />
                        ) : state.status === undefined ? (
                            <span className="border-ansi-comment h-2 w-2 shrink-0 rounded-full border-[1.5px]" />
                        ) : (
                            <StatusDot status={state.status} />
                        )}
                        <span className="text-foreground">
                            <AgentIcon className="h-4 w-4" />
                        </span>
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-1">
                        <span className="flex items-baseline gap-1.5">
                            {/* The project is what the eye looks for, so it leads the row. */}
                            <span
                                className="text-ansi-comment min-w-0 flex-1 truncate text-[13px] leading-4.5"
                                title={place}>
                                <span className="text-foreground text-[15px] leading-none font-semibold">
                                    {project}
                                </span>
                                {task !== null && ` / ${task}`}
                            </span>
                            {age !== null && (
                                <span
                                    className={cn(
                                        "text-ansi-comment shrink-0 tabular-nums",
                                        SMALL_TEXT,
                                        keyBadgeNumber !== null && "invisible",
                                    )}>
                                    {age}
                                </span>
                            )}
                        </span>
                        <span
                            className="text-foreground line-clamp-2 text-[13px] leading-4.5 break-words"
                            title={row.label}>
                            {row.label}
                        </span>
                        {(machine !== null || branch !== null || !approval) && (
                            <span
                                className={cn(
                                    "text-ansi-comment flex items-center gap-1",
                                    SMALL_TEXT,
                                )}>
                                {machine !== null && (
                                    <span className="mr-1 min-w-0 truncate" title={machine}>
                                        {machine}
                                    </span>
                                )}
                                {branch !== null && (
                                    <>
                                        <PenIcon
                                            name="git-branch"
                                            className="h-[11px] w-[11px] shrink-0"
                                        />
                                        <span
                                            className="min-w-0 flex-1 truncate font-mono"
                                            title={branch}>
                                            {branch}
                                        </span>
                                    </>
                                )}
                                {!approval && (
                                    <span
                                        className={cn(
                                            "ml-auto shrink-0",
                                            isRequest && "text-warning font-semibold",
                                        )}>
                                        {state.text}
                                    </span>
                                )}
                            </span>
                        )}
                        {/* What is asked can be long, so it doesn't share a line with the branch. */}
                        {approval && (
                            <span
                                className={cn(
                                    "text-warning font-semibold break-words",
                                    SMALL_TEXT,
                                )}>
                                {state.text} · {approval.title}
                            </span>
                        )}
                    </span>
                    {keyBadgeNumber !== null && (
                        <span className="absolute top-2.5 right-3">
                            <KeyBadge number={keyBadgeNumber} />
                        </span>
                    )}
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
        </div>
    );
}
