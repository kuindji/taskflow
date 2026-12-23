import type { ChatBusyState, RestartBlocker, RestartView } from "@taskflow/shared";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { Button } from "@/components/ui/button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { openSession } from "@/lib/open-session";
import { openUnsavedWork } from "@/lib/open-unsaved-work";
import { cn } from "@/lib/utils";
import { LOCAL_BACKEND_ID, useBackendStore } from "@/stores/backend-store";
import { useRestartStore } from "@/stores/restart-store";
import { useUIStore } from "@/stores/ui-store";
import { restartNowLabel, unreachableText } from "./restart-texts";

interface RestartRow {
    key: string;
    label: string;
    state: string;
    needsYou?: boolean;
    /** Shows what the row is about; false when it can't be shown. */
    open?: () => boolean;
}

const CHAT_STATES: Record<ChatBusyState, string> = {
    "needs-you": "needs you",
    working: "working",
    background: "background command",
    starting: "starting",
};
/** A shorter request ends by itself before anyone could read its row. */
const REQUEST_SHOWN_AFTER_MS = 2_000;

function withDuration(state: string, since: string | null): string {
    if (!since) return state;
    const minutes = Math.floor((Date.now() - new Date(since).getTime()) / 60_000);
    if (minutes < 1) return state;
    if (minutes < 60) return `${state} · ${minutes} min`;
    return `${state} · ${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** The dialog shows the primary machine's schedules, and the restart waits for this one's. */
function openSchedules(): boolean {
    const { primaryId } = useBackendStore.getState();
    if (primaryId && primaryId !== LOCAL_BACKEND_ID) return false;
    const { scheduleManagementOpen, toggleScheduleManagement } = useUIStore.getState();
    if (!scheduleManagementOpen) toggleScheduleManagement();
    return true;
}

function blockerRow(blocker: RestartBlocker): RestartRow | null {
    switch (blocker.kind) {
        case "chat": {
            const { sessionId, label, owner, state, since } = blocker;
            return {
                key: `chat:${sessionId}`,
                label,
                state: withDuration(CHAT_STATES[state], state === "working" ? since : null),
                needsYou: state === "needs-you",
                open: () => openSession(LOCAL_BACKEND_ID, owner, sessionId),
            };
        }
        case "schedule":
            return {
                key: `schedule:${blocker.scheduleId}`,
                label: blocker.name,
                state: "scheduled run",
                open: openSchedules,
            };
        case "request":
            if (Date.now() - new Date(blocker.since).getTime() < REQUEST_SHOWN_AFTER_MS) {
                return null;
            }
            return {
                key: "request",
                label: blocker.label,
                state: withDuration("finishing", blocker.since),
            };
    }
}

function restartRows({ status, unsaved }: RestartView): RestartRow[] {
    return [
        ...(status?.blockers ?? []).map(blockerRow).filter((row) => row !== null),
        ...unsaved.items.map(({ id, label }) => ({
            key: `unsaved:${id}`,
            label,
            state: "unsaved changes",
            open: () => openUnsavedWork(id),
        })),
    ];
}

/** Null without an answer yet, or without chats to count. */
function readyCount({ status }: RestartView): { ready: number; total: number } | null {
    if (!status || status.totalChats === 0) return null;
    const blocking = status.blockers.filter((blocker) => blocker.kind === "chat").length;
    return { ready: status.totalChats - blocking, total: status.totalChats };
}

function counted(count: number, noun: string): string {
    return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function interruptedText({ status }: RestartView): string {
    const parts: string[] = [];
    if (status?.terminals) {
        parts.push(`${counted(status.terminals, "terminal")} will be interrupted.`);
    }
    if (status?.devServers) parts.push(`${counted(status.devServers, "dev server")} will stop.`);
    return parts.join(" ");
}

function RestartRowItem({ row, onOpened }: { row: RestartRow; onOpened: () => void }) {
    const { open } = row;
    const cells = (
        <>
            <span className="min-w-0 flex-1 truncate" title={row.label}>
                {row.label}
            </span>
            <span
                className={cn(
                    "shrink-0 text-xs",
                    row.needsYou ? "text-warning" : "text-muted-foreground",
                )}>
                {row.state}
            </span>
        </>
    );
    const className = "flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left text-sm";
    return (
        <li data-restart-row="">
            {open ? (
                <button
                    type="button"
                    onClick={() => {
                        if (open()) onOpened();
                    }}
                    className={cn(
                        className,
                        "hover:bg-muted focus-visible:ring-ring outline-none focus-visible:ring-2 focus-visible:ring-inset",
                    )}>
                    {cells}
                </button>
            ) : (
                <div className={className}>{cells}</div>
            )}
        </li>
    );
}

function RestartRows({ rows, onOpened }: { rows: RestartRow[]; onOpened: () => void }) {
    return (
        <ul className="-mx-2 max-h-72 overflow-y-auto">
            {rows.map((row) => (
                <RestartRowItem key={row.key} row={row} onOpened={onOpened} />
            ))}
        </ul>
    );
}

/** What a restart is waiting for. Hidden, it leaves the wait on. */
export function RestartDialog() {
    const view = useRestartStore((s) => s.view);
    const open = useRestartStore((s) => s.dialogOpen && s.view.phase === "waiting");
    const asking = useRestartStore((s) => s.asking);
    const { setDialogOpen, restartNow, restartAnyway, stopAsking } = useRestartStore.getState();
    const hide = () => setDialogOpen(false);

    const updating = view.reason !== "restart";
    const verb = updating ? "Update" : "Restart";
    const count = readyCount(view);
    const waitTitle = `${updating ? "Updating" : "Restarting"} when agents finish`;
    const rows = restartRows(view);
    const saveFailed = view.error?.kind === "save-failed" ? view.error.message : null;
    const interrupted = interruptedText(view);
    const places = counted(view.unsaved.items.length, "place");

    return (
        <Dialog open={open} onOpenChange={setDialogOpen}>
            <DialogContent
                showCloseButton={false}
                onOpenAutoFocus={(event) => {
                    // It can open by itself, and a key meant for the page must not press a button.
                    event.preventDefault();
                    if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
                }}>
                {asking ? (
                    <>
                        <DialogHeader>
                            <DialogTitle>{verb} now?</DialogTitle>
                            <DialogDescription>
                                Unsaved changes in {places} will be lost.
                            </DialogDescription>
                        </DialogHeader>
                        <RestartRows
                            rows={rows.filter((row) => row.key.startsWith("unsaved:"))}
                            onOpened={hide}
                        />
                        <DialogFooter>
                            <Button variant="outline" size="sm" onClick={stopAsking}>
                                Back
                            </Button>
                            <Button variant="destructive" size="sm" onClick={restartAnyway}>
                                {verb} anyway
                            </Button>
                        </DialogFooter>
                    </>
                ) : (
                    <>
                        <DialogHeader>
                            <DialogTitle className="leading-snug">
                                {count
                                    ? `${waitTitle}: ${count.ready} of ${count.total} ready`
                                    : waitTitle}
                            </DialogTitle>
                            <DialogDescription>
                                {saveFailed !== null
                                    ? `Couldn't save the list of chats to resume: ${saveFailed}.`
                                    : view.backendUnreachable
                                      ? unreachableText(view.reason)
                                      : !view.status
                                        ? "Checking what is still running…"
                                        : rows.length === 0
                                          ? "Everything is ready. Taskflow restarts in a moment."
                                          : "Chats resume by themselves after the restart."}
                            </DialogDescription>
                        </DialogHeader>
                        {rows.length > 0 && <RestartRows rows={rows} onOpened={hide} />}
                        {interrupted && (
                            <p className="text-muted-foreground text-xs">{interrupted}</p>
                        )}
                        <DialogFooter>
                            <Button variant="ghost" size="sm" onClick={hide}>
                                Hide
                            </Button>
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={() => window.taskflow?.cancelRestart()}>
                                Cancel
                            </Button>
                            {saveFailed !== null && (
                                <Button
                                    variant="outline"
                                    size="sm"
                                    onClick={() => restartNow({ withoutList: true })}>
                                    {verb} without resuming
                                </Button>
                            )}
                            <Button size="sm" onClick={() => restartNow()}>
                                {saveFailed === null ? restartNowLabel(view.reason) : "Try again"}
                            </Button>
                        </DialogFooter>
                    </>
                )}
            </DialogContent>
        </Dialog>
    );
}

/** Takes the update button's place in the sidebar while a restart waits. */
export function RestartProgressButton() {
    const view = useRestartStore((s) => s.view);
    const setDialogOpen = useRestartStore((s) => s.setDialogOpen);
    const count = readyCount(view);
    const label = view.reason === "restart" ? "Waiting to restart" : "Waiting to update";
    return (
        <Button
            variant="ghost"
            size={count ? "xs" : "icon-xs"}
            onClick={() => setDialogOpen(true)}
            aria-label={count ? `${label}: ${count.ready} of ${count.total} ready` : label}
            tooltip={
                view.backendUnreachable || view.error
                    ? `${label}, but something is wrong. Click for details`
                    : `${label} when agents finish`
            }
            tooltipSide="right"
            className={cn(
                "px-1 tabular-nums [-webkit-app-region:no-drag]",
                view.backendUnreachable || view.error ? "text-destructive" : "text-accent",
            )}>
            {count ? (
                `${count.ready}/${count.total}`
            ) : (
                <PenIcon name="spinner" className="h-3.5 w-3.5 animate-spin" />
            )}
        </Button>
    );
}
