import { useCallback, useMemo, useRef, useState } from "react";
import { AGENT_DISPLAY_NAMES } from "@taskflow/shared";
import type { ProviderStatus } from "@taskflow/shared";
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
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { AGENT_META } from "@/components/workspace/tab-constants";
import { useLiveBackendIds } from "@/hooks/useLiveBackendIds";
import type { Scoped } from "@/lib/backend-scope";
import { useBackendStore } from "@/stores/backend-store";
import { useProviderUpdateStore } from "@/stores/provider-update-store";

type ProviderRow = Scoped<ProviderStatus>;

/** Updates that wait for the user's answer. */
interface Question {
    id: number;
    /** With the session counts to confirm. */
    rows: ProviderRow[];
    /** What had the focus when the user asked for them. */
    opener: Element | null;
}

function isBusy({ run }: ProviderRow): boolean {
    return run?.state === "waiting" || run?.state === "updating";
}

function canStart(row: ProviderRow): boolean {
    return row.availability === "available" && !isBusy(row);
}

function isListed({ availability, run }: ProviderRow): boolean {
    return availability === "available" || availability === "blocked" || run !== undefined;
}

function rowKey({ backendId, type }: ProviderRow): string {
    return `${backendId}:${type}`;
}

/** Names one result of one agent, null for a row without one. */
function resultKey(row: ProviderRow): string | null {
    return row.run?.state === "updated" ? `${rowKey(row)}:${row.run.version}` : null;
}

function plural(count: number, noun: string): string {
    return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** What is known of the two versions; empty when neither could be read. */
function versionText({ installed, latest }: ProviderRow): string {
    return latest && latest !== installed ? `${installed || "?"} → ${latest}` : installed;
}

function statusText(row: ProviderRow): string {
    switch (row.run?.state) {
        case "waiting":
            return "Waiting…";
        case "updating":
            return "Updating…";
        case "updated":
            return `Updated to ${row.run.version}`;
        default:
            return versionText(row);
    }
}

function useMachineName(): (backendId: string) => string {
    const machines = useBackendStore((s) => s.machines);
    return useCallback(
        (backendId) => machines.find((m) => m.id === backendId)?.displayName ?? backendId,
        [machines],
    );
}

interface ProviderUpdateRowProps {
    row: ProviderRow;
    onUpdate: (row: ProviderRow) => void;
}

function ProviderUpdateRow({ row, onUpdate }: ProviderUpdateRowProps) {
    const { type, run, availability, blockedReason, liveSessions } = row;
    const { icon: Icon, colorClass } = AGENT_META[type];
    const failed = run?.state === "failed";
    return (
        <li data-provider-row="" className="px-3 py-1.5">
            <div className="flex min-h-6 items-center gap-2">
                <span className={colorClass}>
                    <Icon className="h-3.5 w-3.5" />
                </span>
                <span className="text-foreground shrink-0 text-sm">
                    {AGENT_DISPLAY_NAMES[type]}
                </span>
                <span className="text-muted-foreground min-w-0 flex-1 truncate text-xs">
                    {statusText(row)}
                </span>
                {canStart(row) && (
                    <Button
                        variant="outline"
                        size="xs"
                        onClick={() => onUpdate(row)}
                        className="shrink-0 [-webkit-app-region:no-drag]">
                        {failed ? "Retry" : "Update"}
                    </Button>
                )}
            </div>
            <div className="text-muted-foreground pl-5.5 text-xs">
                {availability === "blocked" && !isBusy(row) && run?.state !== "updated" && (
                    <p>{blockedReason}</p>
                )}
                {run?.state === "confirm" && canStart(row) && (
                    <p>More sessions started. Confirm to update.</p>
                )}
                {failed && (
                    <p className="text-destructive max-h-[6lh] overflow-y-auto wrap-anywhere whitespace-pre-wrap select-text">
                        Update failed: {run.message}
                    </p>
                )}
                {liveSessions > 0 && <p>{plural(liveSessions, "session")} running</p>}
            </div>
        </li>
    );
}

interface ProviderUpdateListProps {
    rows: ProviderRow[];
    liveIds: string[];
    onUpdate: (row: ProviderRow) => void;
}

function ProviderUpdateList({ rows, liveIds, onUpdate }: ProviderUpdateListProps) {
    const machineName = useMachineName();
    if (rows.length === 0) {
        return <div className="text-muted-foreground px-3 py-4 text-sm">No updates available</div>;
    }
    return (
        <div className="max-h-80 min-h-0 overflow-y-auto py-1">
            {liveIds.map((backendId) => {
                const own = rows.filter((row) => row.backendId === backendId);
                if (own.length === 0) return null;
                return (
                    <div key={backendId}>
                        {liveIds.length > 1 && (
                            <div
                                data-provider-machine=""
                                className="text-muted-foreground truncate px-3 pt-2 pb-1 text-xs">
                                {machineName(backendId)}
                            </div>
                        )}
                        <ul>
                            {own.map((row) => (
                                <ProviderUpdateRow key={row.type} row={row} onUpdate={onUpdate} />
                            ))}
                        </ul>
                    </div>
                );
            })}
        </div>
    );
}

interface ConfirmUpdateDialogProps {
    rows: ProviderRow[];
    nameMachines: boolean;
    onConfirm: () => void;
    onClose: () => void;
    /** Called when the dialog is gone: Radix has no trigger to give the focus back to. */
    restoreFocus: () => void;
}

function ConfirmUpdateDialog({
    rows,
    nameMachines,
    onConfirm,
    onClose,
    restoreFocus,
}: ConfirmUpdateDialogProps) {
    const machineName = useMachineName();
    const affected = rows.filter((row) => row.liveSessions > 0);
    const [only] = rows.length === 1 ? rows : [];
    return (
        <AlertDialog open onOpenChange={(open) => !open && onClose()}>
            <AlertDialogContent
                className="max-h-[calc(100%-2rem)] overflow-y-auto"
                onCloseAutoFocus={(event) => {
                    event.preventDefault();
                    restoreFocus();
                }}>
                <AlertDialogHeader>
                    <AlertDialogTitle>
                        {only
                            ? `Update ${AGENT_DISPLAY_NAMES[only.type]}?`
                            : "Update all providers?"}
                    </AlertDialogTitle>
                    <AlertDialogDescription asChild>
                        {only ? (
                            <p>
                                {plural(
                                    only.liveSessions,
                                    `${AGENT_DISPLAY_NAMES[only.type]} session`,
                                )}{" "}
                                {only.liveSessions === 1 ? "is" : "are"} running. Updating replaces
                                files {only.liveSessions === 1 ? "it" : "they"} may be using.
                            </p>
                        ) : (
                            <div>
                                <ul>
                                    {affected.map((row) => (
                                        <li key={rowKey(row)}>
                                            {nameMachines && `${machineName(row.backendId)} · `}
                                            {AGENT_DISPLAY_NAMES[row.type]}:{" "}
                                            {plural(row.liveSessions, "session")} running
                                        </li>
                                    ))}
                                </ul>
                                <p className="mt-2">
                                    Updating replaces files these sessions may be using.
                                </p>
                            </div>
                        )}
                    </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction onClick={onConfirm}>Update</AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}

function ProviderUpdatesButton() {
    const providers = useProviderUpdateStore((s) => s.providers);
    const fetchProviderUpdates = useProviderUpdateStore((s) => s.fetchProviderUpdates);
    const updateProvider = useProviderUpdateStore((s) => s.updateProvider);
    const liveIds = useLiveBackendIds();
    const [open, setOpen] = useState(false);
    /** Results that were on screen when the list closed; they are not shown again. */
    const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set());
    /** The dialog asks about the first. */
    const [questions, setQuestions] = useState<Question[]>([]);
    const lastQuestionId = useRef(0);
    const popoverRef = useRef<HTMLDivElement>(null);

    // Forget what no longer applies, so it can't come back later: results that are gone, and
    // questions about machines that went offline.
    const results = new Set(providers.map(resultKey));
    if ([...seen].some((key) => !results.has(key))) {
        setSeen(new Set([...seen].filter((key) => results.has(key))));
    }
    const isLive = (row: ProviderRow) => liveIds.includes(row.backendId);
    if (questions.some((asked) => !asked.rows.every(isLive))) {
        setQuestions(
            questions
                .map((asked) => ({ ...asked, rows: asked.rows.filter(isLive) }))
                .filter((asked) => asked.rows.some((row) => row.liveSessions > 0)),
        );
    }

    const rows = useMemo(
        () =>
            providers
                .filter((row) => liveIds.includes(row.backendId))
                .map((row) => {
                    const key = resultKey(row);
                    return key !== null && seen.has(key) ? { ...row, run: undefined } : row;
                })
                .filter(isListed),
        [providers, liveIds, seen],
    );
    const startable = rows.filter(canStart);
    const busy = rows.some(isBusy);
    const question = questions.at(0);

    const handleOpenChange = (next: boolean) => {
        // The dialog takes the focus, which would close the list under it.
        if (!next && question) return;
        setOpen(next);
        if (next) {
            for (const id of liveIds) void fetchProviderUpdates(id, true);
            return;
        }
        const keys = rows.map(resultKey).filter((key) => key !== null);
        if (keys.length > 0) setSeen((previous) => new Set([...previous, ...keys]));
    };

    const ask = (asked: ProviderRow[], opener: Element | null) => {
        const id = ++lastQuestionId.current;
        // The button is gone when the list was closed before the backend answered.
        const focused = opener?.isConnected ? opener : document.activeElement;
        setQuestions((previous) => {
            // A double click brings the same question twice.
            const known = new Set(previous.flatMap((question) => question.rows.map(rowKey)));
            const rows = asked.filter((row) => !known.has(rowKey(row)));
            return rows.length > 0 ? [...previous, { id, rows, opener: focused }] : previous;
        });
    };

    /** Sends the updates with the session counts their rows show. */
    const send = async (confirmed: ProviderRow[], opener: Element | null) => {
        const answers = await Promise.all(
            confirmed.map((row) => updateProvider(row, row.liveSessions)),
        );
        const again = confirmed.flatMap((row, index) => {
            const answer = answers[index];
            return answer ? [{ ...row, liveSessions: answer.confirm }] : [];
        });
        if (again.length > 0) ask(again, opener);
    };

    const start = (chosen: ProviderRow[]) => {
        const opener = document.activeElement;
        if (chosen.some((row) => row.liveSessions > 0)) ask(chosen, opener);
        else void send(chosen, opener);
    };

    const restoreFocus = (opener: Element | null) => {
        if (opener instanceof HTMLElement) opener.focus();
        // The button that asked is gone or disabled once its update has started.
        if (document.activeElement !== opener) popoverRef.current?.focus();
    };

    // Stays while open, so finishing the last update doesn't pull the popover's anchor away.
    const visible = startable.length > 0 || busy || open;

    return (
        <>
            {visible && (
                <Popover open={open} onOpenChange={handleOpenChange}>
                    <PopoverTrigger asChild>
                        <Button
                            variant="ghost"
                            size="icon-xs"
                            aria-label="Provider updates"
                            tooltip="Provider updates"
                            tooltipSide="bottom"
                            className="relative [-webkit-app-region:no-drag]">
                            <PenIcon
                                name={busy ? "spinner" : "download"}
                                className={busy ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"}
                            />
                            {startable.length > 0 && (
                                <span className="bg-accent text-accent-foreground absolute -top-0.5 -right-0.5 flex h-3 min-w-3 items-center justify-center rounded-full px-0.5 text-[8px] font-medium">
                                    {startable.length}
                                </span>
                            )}
                        </Button>
                    </PopoverTrigger>
                    <PopoverContent
                        ref={popoverRef}
                        side="top"
                        align="start"
                        sideOffset={8}
                        collisionPadding={8}
                        className="flex max-h-(--radix-popover-content-available-height) w-96 max-w-(--radix-popover-content-available-width) flex-col p-0">
                        <div className="border-border flex shrink-0 items-center justify-between border-b px-3 py-2">
                            <span className="text-sm font-medium">Provider updates</span>
                            <Button
                                variant="outline"
                                size="xs"
                                disabled={startable.length === 0}
                                onClick={() => start(startable)}
                                className="[-webkit-app-region:no-drag]">
                                Update all
                            </Button>
                        </div>
                        <ProviderUpdateList
                            rows={rows}
                            liveIds={liveIds}
                            onUpdate={(row) => start([row])}
                        />
                    </PopoverContent>
                </Popover>
            )}
            {question && (
                // Keyed, so that the next question starts with the focus on Cancel again.
                <ConfirmUpdateDialog
                    key={question.id}
                    rows={question.rows}
                    nameMachines={liveIds.length > 1}
                    onConfirm={() => void send(question.rows, question.opener)}
                    restoreFocus={() => restoreFocus(question.opener)}
                    onClose={() => setQuestions((previous) => previous.slice(1))}
                />
            )}
        </>
    );
}

export { ProviderUpdatesButton };
