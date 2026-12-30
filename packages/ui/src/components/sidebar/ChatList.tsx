import { useMemo } from "react";
import { chatAge } from "@taskflow/shared";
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
            <h2 className="text-muted-foreground m-0 flex justify-between px-4 pt-2.5 pb-1 text-xs font-semibold">
                <span>{group.title}</span>
                <span className="tabular-nums">{group.rows.length}</span>
            </h2>
            {/* The whole sidebar drags the window; the rows and the gaps between them don't. */}
            <div className="flex flex-col gap-0.5 px-1.5 [-webkit-app-region:no-drag]">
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
    const { icon: AgentIcon, colorClass } = AGENT_META[row.type];
    const approval = row.attention?.approval;
    const age = chatAge(row.createdAt, now);
    const isRequest = state.group === "needs-you";
    const place = `${machine === null ? "" : `${machine} · `}${project}${task === null ? "" : ` / ${task}`}`;
    const stateText = (
        <span className={cn("shrink-0", isRequest ? "text-warning" : "text-ansi-comment")}>
            {state.text}
        </span>
    );
    return (
        <div className={cn(sidebarRowVariants({ active: isOpen }), "p-0")}>
            <button
                type="button"
                data-chat-row=""
                aria-current={isOpen}
                onClick={() => openRow(row)}
                className="focus-visible:ring-ring relative flex w-full cursor-pointer items-start gap-1.5 rounded-lg px-2.5 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset">
                <span className="flex h-5 shrink-0 items-center gap-1.5">
                    {state.group === "unsent" ? (
                        <PenIcon name="edit" className="text-ansi-comment h-2 w-2 shrink-0" />
                    ) : state.status === undefined ? (
                        <span className="border-border h-2 w-2 shrink-0 rounded-full border-[1.5px]" />
                    ) : (
                        <StatusDot status={state.status} />
                    )}
                    <span className={colorClass}>
                        <AgentIcon className="h-3.5 w-3.5" />
                    </span>
                </span>
                <span className="min-w-0 flex-1 text-xs">
                    <span className="flex items-baseline gap-1.5">
                        <span
                            className="text-foreground min-w-0 flex-1 truncate text-sm"
                            title={row.label}>
                            {row.label}
                        </span>
                        {age !== null && (
                            <span className="text-ansi-comment shrink-0 tabular-nums">{age}</span>
                        )}
                    </span>
                    <span className="text-ansi-comment mt-0.5 block truncate" title={place}>
                        {machine !== null && `${machine} · `}
                        <span className="text-secondary-foreground">{project}</span>
                        {task !== null && ` / ${task}`}
                    </span>
                    {branch !== null && (
                        <span className="mt-0.5 flex items-center gap-1">
                            <PenIcon
                                name="git-branch"
                                className="text-ansi-comment h-3 w-3 shrink-0"
                            />
                            <span
                                className="text-ansi-comment min-w-0 flex-1 truncate font-mono"
                                title={branch}>
                                {branch}
                            </span>
                            {!approval && stateText}
                        </span>
                    )}
                    {/* What is asked can be long, so it doesn't share a line with the branch. */}
                    {approval ? (
                        <span className="text-warning mt-0.5 block break-words">
                            {state.text} · {approval.title}
                        </span>
                    ) : (
                        branch === null && <span className="mt-0.5 flex">{stateText}</span>
                    )}
                </span>
                {keyBadgeNumber !== null && (
                    <span className="absolute top-1.5 right-2">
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
    );
}
