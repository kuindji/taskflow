import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useToday } from "@taskflow/session-ui/core";
import {
    CHATS_EMPTY,
    CLOSED_CHATS_OUTDATED,
    chatHistory,
    closedTime,
    filterChats,
    groupChats,
    isOpenChat,
} from "@taskflow/shared";
import type { ClosedChat, HistoryChat, OpenChat, SessionRef } from "@taskflow/shared";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { Button } from "@/components/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Toolbar } from "@/components/ui/toolbar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { AGENT_META } from "@/components/workspace/tab-constants";
import {
    MASTER_WORKSPACE_KEY,
    useActiveWorkspace,
    workspaceBackendId,
    workspaceOwner,
} from "@/hooks/useActiveWorkspace";
import useIsElectron from "@/hooks/useIsElectron";
import { usePanelActivation } from "@/hooks/usePanelActivation";
import { useWorkspaceBackend } from "@/hooks/useWorkspaceBackend";
import { openSession } from "@/lib/open-session";
import { cn } from "@/lib/utils";
import { useBackendStore } from "@/stores/backend-store";
import { useClosedChatStore } from "@/stores/closed-chat-store";
import { confirm } from "@/stores/dialog-store";
import { useUIStore } from "@/stores/ui-store";

const ROW_SELECTOR = "[data-chat-row]";
const NO_SESSIONS: SessionRef[] = [];

function PanelNote({ children }: { children: React.ReactNode }) {
    return <div className="text-muted-foreground p-3 text-[13px]">{children}</div>;
}

interface ChatRowButtonProps extends Omit<React.ComponentProps<"button">, "type"> {
    chat: HistoryChat;
    busy?: boolean;
}

/** What a row shows of its chat; `children` go below the name. */
function ChatRowButton({ chat, busy = false, className, children, ...props }: ChatRowButtonProps) {
    const { icon: AgentIcon, colorClass } = AGENT_META[chat.type];
    return (
        <button
            {...props}
            type="button"
            data-chat-row={chat.id}
            aria-busy={busy}
            className={cn(
                "flex min-w-0 flex-1 items-start gap-1.5 rounded-sm px-1.5 py-1 text-left",
                className,
            )}>
            <span className="flex h-5 shrink-0 items-center">
                {busy ? (
                    <PenIcon name="spinner" className="h-3.5 w-3.5 animate-spin" />
                ) : (
                    <AgentIcon className={cn("h-3.5 w-3.5", colorClass)} />
                )}
            </span>
            <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] leading-5" title={chat.label}>
                    {chat.label}
                </span>
                {children}
            </span>
        </button>
    );
}

/** Goes to the chat's tab. It has no menu: Delete is for closed chats. */
function OpenChatRow({ workspaceKey, chat }: { workspaceKey: string; chat: OpenChat }) {
    const handleOpen = () => {
        const backendId = workspaceBackendId(workspaceKey);
        if (backendId) openSession(backendId, workspaceOwner(workspaceKey), chat.id);
    };
    return (
        <li className="hover:bg-island-base focus-within:bg-island-base flex rounded-sm">
            <ChatRowButton chat={chat} onClick={handleOpen}>
                <span className="text-muted-foreground block text-xs">open</span>
            </ChatRowButton>
        </li>
    );
}

interface ClosedChatRowProps {
    workspaceKey: string;
    chat: ClosedChat;
}

function ClosedChatRow({ workspaceKey, chat }: ClosedChatRowProps) {
    const state = useClosedChatStore((s) => s.rows[chat.id]);
    const busy = state?.busy ?? false;

    const handleRestore = () => {
        if (busy) return;
        // The store keeps a failure on the row.
        useClosedChatStore
            .getState()
            .restore(workspaceKey, chat.id)
            .catch(() => {});
    };

    const handleDelete = () => {
        void confirm({
            title: `Delete "${chat.label}"?`,
            description: "The conversation is removed from Taskflow and can't be restored.",
            confirmLabel: "Delete",
            variant: "destructive",
            onConfirm: () => useClosedChatStore.getState().remove(workspaceKey, chat.id),
        });
    };

    const button = (
        <ChatRowButton
            chat={chat}
            busy={busy}
            onClick={handleRestore}
            className={cn(!chat.restorable && "opacity-60")}>
            <span className="text-muted-foreground block text-xs">closed {closedTime(chat)}</span>
            {!chat.restorable && (
                <span className="text-muted-foreground block text-xs">Can&apos;t be restored</span>
            )}
        </ChatRowButton>
    );

    return (
        <li>
            <div className="group hover:bg-island-base focus-within:bg-island-base flex items-start rounded-sm">
                {chat.restorable || !chat.reason ? (
                    button
                ) : (
                    <Tooltip delayDuration={500}>
                        <TooltipTrigger asChild>{button}</TooltipTrigger>
                        <TooltipContent side="bottom">{chat.reason}</TooltipContent>
                    </Tooltip>
                )}
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button
                            variant="ghost"
                            size="icon-xs"
                            disabled={busy}
                            aria-label={`Actions for ${chat.label}`}
                            className="opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100">
                            <PenIcon name="more" className="h-4 w-4" />
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                        <DropdownMenuItem variant="destructive" onSelect={handleDelete}>
                            <PenIcon name="delete" className="h-4 w-4" />
                            Delete
                        </DropdownMenuItem>
                    </DropdownMenuContent>
                </DropdownMenu>
            </div>
            {state?.error && (
                <p role="alert" className="text-destructive px-1.5 pb-1 text-xs break-words">
                    {state.error}
                </p>
            )}
        </li>
    );
}

interface ChatListProps {
    workspaceKey: string;
    /** Of the same task or project. */
    sessions: SessionRef[];
}

/** The chats of one task or project, open and closed. Keyed by it, so the filter starts empty. */
function ChatList({ workspaceKey, sessions }: ChatListProps) {
    const [query, setQuery] = useState("");
    const slice = useClosedChatStore((s) => s.byWorkspace[workspaceKey]);
    const fetchChats = useClosedChatStore((s) => s.fetch);
    const rootRef = useRef<HTMLDivElement>(null);
    const filterRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        void fetchChats(workspaceKey);
    }, [fetchChats, workspaceKey]);

    usePanelActivation(
        "fileexplorer",
        useCallback(() => filterRef.current?.focus(), []),
    );

    const today = useToday();
    const status = slice?.status ?? "loading";
    const closed = slice?.chats;
    const chats = useMemo(() => chatHistory(sessions, closed ?? []), [sessions, closed]);
    const groups = useMemo(
        () => groupChats(filterChats(chats, query), today),
        [chats, query, today],
    );

    const handleKeyDown = (event: React.KeyboardEvent) => {
        // A row's menu renders elsewhere, but its keys bubble here through React.
        if (!(event.target instanceof HTMLElement) || !rootRef.current?.contains(event.target)) {
            return;
        }
        const inFilter = event.target === filterRef.current;
        const row = event.target.closest<HTMLElement>(ROW_SELECTOR);
        if (!inFilter && !row) return;
        const rows = [...rootRef.current.querySelectorAll<HTMLElement>(ROW_SELECTOR)];
        const index = row ? rows.indexOf(row) : -1;
        let target: HTMLElement | null | undefined;
        if (event.key === "ArrowDown") target = rows[index + 1];
        else if (event.key === "ArrowUp" && row) target = rows[index - 1] ?? filterRef.current;
        else if (event.key === "Home" && row) target = rows[0];
        else if (event.key === "End" && row) target = rows.at(-1);
        else return;
        event.preventDefault();
        target?.focus();
    };

    // Open chats are known without the machine's answer.
    let note: string | null = null;
    if (status === "outdated") note = CLOSED_CHATS_OUTDATED;
    else if (chats.length === 0 && status === "loading") note = "Loading…";
    else if (chats.length === 0 && status === "ready") note = CHATS_EMPTY;

    return (
        <div ref={rootRef} className="flex min-h-0 flex-1 flex-col" onKeyDown={handleKeyDown}>
            {status === "error" && (
                <div className="flex flex-col items-start gap-2 p-3">
                    <p role="alert" className="text-destructive text-[13px] break-words">
                        Closed chats could not be loaded: {slice?.error}
                    </p>
                    <Button
                        size="xs"
                        variant="outline"
                        onClick={() => void fetchChats(workspaceKey)}>
                        Try again
                    </Button>
                </div>
            )}
            {chats.length > 0 && (
                <>
                    <div className="p-2 pb-0">
                        <div className="border-border bg-background flex items-center rounded-md border">
                            <input
                                ref={filterRef}
                                type="text"
                                value={query}
                                onChange={(event) => setQuery(event.target.value)}
                                placeholder="Filter…"
                                aria-label="Filter chats"
                                className="min-w-0 flex-1 bg-transparent px-2 py-1 text-xs outline-none"
                            />
                        </div>
                    </div>
                    <div className="min-h-0 flex-1 overflow-auto p-2">
                        {groups.length === 0 && <PanelNote>No matching chats.</PanelNote>}
                        {groups.map((group) => (
                            <section key={group.title} className="mb-2">
                                <h3 className="text-muted-foreground px-1.5 py-1 text-xs font-medium">
                                    {group.title}
                                </h3>
                                <ul>
                                    {group.chats.map((chat) =>
                                        isOpenChat(chat) ? (
                                            <OpenChatRow
                                                key={chat.id}
                                                workspaceKey={workspaceKey}
                                                chat={chat}
                                            />
                                        ) : (
                                            <ClosedChatRow
                                                key={chat.id}
                                                workspaceKey={workspaceKey}
                                                chat={chat}
                                            />
                                        ),
                                    )}
                                </ul>
                            </section>
                        ))}
                    </div>
                </>
            )}
            {note && <PanelNote>{note}</PanelNote>}
        </div>
    );
}

function ChatsPanel() {
    const { workspaceKey, task, project } = useActiveWorkspace();
    const backendId = useWorkspaceBackend();
    const machineState = useBackendStore((s) => s.machines.find((m) => m.id === backendId)?.state);
    const offline = machineState !== undefined && machineState !== "attached";
    const toggleChatsPanel = useUIStore((s) => s.toggleChatsPanel);
    const isElectron = useIsElectron();

    return (
        <div className="flex min-h-0 flex-1 flex-col">
            <Toolbar className={cn("gap-2", isElectron && "[-webkit-app-region:drag]")}>
                <span className="text-muted-foreground ml-2 flex h-6 items-center text-xs font-medium">
                    Chats
                </span>
                <div className="flex-1" />
                <Button
                    variant="ghost"
                    size="icon-xs"
                    onClick={toggleChatsPanel}
                    aria-label="Hide chats"
                    tooltip="Hide chats"
                    tooltipSide="bottom"
                    className="[-webkit-app-region:no-drag]">
                    <PenIcon name="close" className="h-3 w-3" />
                </Button>
            </Toolbar>
            {workspaceKey === MASTER_WORKSPACE_KEY ? (
                <PanelNote>Chats closed in the master workspace are not kept.</PanelNote>
            ) : !workspaceKey ? (
                <PanelNote>Select a task or project to see its chats.</PanelNote>
            ) : offline ? (
                <PanelNote>This machine is offline.</PanelNote>
            ) : (
                <ChatList
                    key={workspaceKey}
                    workspaceKey={workspaceKey}
                    sessions={(task ?? project)?.sessions ?? NO_SESSIONS}
                />
            )}
        </div>
    );
}

export { ChatsPanel };
