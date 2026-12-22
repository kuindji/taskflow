import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { closedTime, filterClosedChats, groupClosedChats } from "@taskflow/shared";
import type { ClosedChat } from "@taskflow/shared";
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
import { MASTER_WORKSPACE_KEY, useActiveWorkspace } from "@/hooks/useActiveWorkspace";
import useIsElectron from "@/hooks/useIsElectron";
import { usePanelActivation } from "@/hooks/usePanelActivation";
import { useWorkspaceBackend } from "@/hooks/useWorkspaceBackend";
import { cn } from "@/lib/utils";
import { useBackendStore } from "@/stores/backend-store";
import { CLOSED_CHATS_OUTDATED, useClosedChatStore } from "@/stores/closed-chat-store";
import { confirm } from "@/stores/dialog-store";
import { useUIStore } from "@/stores/ui-store";

const ROW_SELECTOR = "[data-chat-row]";

function PanelNote({ children }: { children: React.ReactNode }) {
    return <div className="text-muted-foreground p-3 text-[13px]">{children}</div>;
}

interface ChatRowProps {
    workspaceKey: string;
    chat: ClosedChat;
}

function ChatRow({ workspaceKey, chat }: ChatRowProps) {
    const state = useClosedChatStore((s) => s.rows[chat.id]);
    const busy = state?.busy ?? false;
    const { icon: AgentIcon, colorClass } = AGENT_META[chat.type];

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
        <button
            type="button"
            data-chat-row={chat.id}
            aria-busy={busy}
            onClick={handleRestore}
            className={cn(
                "flex min-w-0 flex-1 items-start gap-1.5 rounded-sm px-1.5 py-1 text-left",
                !chat.restorable && "opacity-60",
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
                <span className="text-muted-foreground block text-xs">
                    closed {closedTime(chat)}
                </span>
                {!chat.restorable && (
                    <span className="text-muted-foreground block text-xs">
                        Can&apos;t be restored
                    </span>
                )}
            </span>
        </button>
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

/** The current local day, also after midnight. */
function useToday(): Date {
    const [today, setToday] = useState(() => new Date());
    useEffect(() => {
        const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
        const timer = setTimeout(() => setToday(new Date()), tomorrow.getTime() - today.getTime());
        return () => clearTimeout(timer);
    }, [today]);
    return today;
}

/** The closed chats of one task or project. Keyed by it, so the filter starts empty. */
function ClosedChatList({ workspaceKey }: { workspaceKey: string }) {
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
    const chats = slice?.chats;
    const groups = useMemo(
        () => groupClosedChats(filterClosedChats(chats ?? [], query), today),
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

    if (!slice || (slice.status === "loading" && slice.chats.length === 0)) {
        return <PanelNote>Loading…</PanelNote>;
    }
    if (slice.status === "outdated") return <PanelNote>{CLOSED_CHATS_OUTDATED}</PanelNote>;

    return (
        <div ref={rootRef} className="flex min-h-0 flex-1 flex-col" onKeyDown={handleKeyDown}>
            {slice.status === "error" && (
                <div className="flex flex-col items-start gap-2 p-3">
                    <p role="alert" className="text-destructive text-[13px] break-words">
                        Closed chats could not be loaded: {slice.error}
                    </p>
                    <Button
                        size="xs"
                        variant="outline"
                        onClick={() => void fetchChats(workspaceKey)}>
                        Try again
                    </Button>
                </div>
            )}
            {slice.chats.length > 0 ? (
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
                                    {group.chats.map((chat) => (
                                        <ChatRow
                                            key={chat.id}
                                            workspaceKey={workspaceKey}
                                            chat={chat}
                                        />
                                    ))}
                                </ul>
                            </section>
                        ))}
                    </div>
                </>
            ) : (
                slice.status === "ready" && (
                    <PanelNote>Chats you close appear here for 30 days.</PanelNote>
                )
            )}
        </div>
    );
}

function ChatsPanel() {
    const { workspaceKey } = useActiveWorkspace();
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
                <PanelNote>Select a task or project to see its closed chats.</PanelNote>
            ) : offline ? (
                <PanelNote>This machine is offline.</PanelNote>
            ) : (
                <ClosedChatList key={workspaceKey} workspaceKey={workspaceKey} />
            )}
        </div>
    );
}

export { ChatsPanel };
