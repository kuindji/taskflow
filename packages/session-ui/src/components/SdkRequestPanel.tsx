import {
    useEffect,
    useId,
    useLayoutEffect,
    useRef,
    useState,
    type FocusEvent,
    type ReactNode,
} from "react";
import type { SecretRequestReply } from "@taskflow/shared";
import {
    byCreatedAt,
    nextOpenRequest,
    panelRequestHeading,
    panelRequestId,
    type PanelRequest,
} from "../requests/request-panel";
import { secretCardKey } from "../requests/secret-requests";
import { cn } from "../utils/cn";
import { Reveal, revealTiming } from "../utils/Reveal";
import { REQUEST_PANEL_FILL, REQUEST_SIDES } from "./request-form";
import { SdkPendingApprovalCard, type SdkPendingApprovalCardProps } from "./SdkPendingApprovalCard";
import {
    SdkPendingUserInputCard,
    type SdkPendingUserInputCardProps,
} from "./SdkPendingUserInputCard";
import { SdkSecretRequestCard } from "./SdkSecretRequestCard";

interface PanelEntry {
    request: PanelRequest;
    /** It came while the panel was there, so it moves in. */
    arrived: boolean;
    /** It is gone, and stays until it has moved out: open or collapsed, as it was. */
    leaving: { open: boolean } | null;
}

interface PanelState {
    requests: readonly PanelRequest[];
    entries: readonly PanelEntry[];
    openId: string | null;
}

const entryId = (entry: PanelEntry) => panelRequestId(entry.request);

/** Changes when a request gets a fresh form. */
const formKey = (request: PanelRequest) =>
    request.kind === "secret_request" ? secretCardKey(request) : request.requestId;

function initialState(requests: readonly PanelRequest[]): PanelState {
    return {
        requests,
        entries: requests.map((request) => ({ request, arrived: false, leaving: null })),
        openId: nextOpenRequest({ ids: [], openId: null }, requests.map(panelRequestId)),
    };
}

function withRequests(state: PanelState, requests: readonly PanelRequest[]): PanelState {
    const byId = new Map(requests.map((request) => [panelRequestId(request), request]));
    const kept = state.entries.map((entry): PanelEntry => {
        const id = entryId(entry);
        const request = byId.get(id);
        byId.delete(id);
        if (request) return { ...entry, request, leaving: null };
        return { ...entry, leaving: entry.leaving ?? { open: state.openId === id } };
    });
    const added = Array.from(byId.values(), (request): PanelEntry => ({
        request,
        arrived: true,
        leaving: null,
    }));
    return {
        requests,
        // Stable, so requests of the same moment never change places.
        entries: [...kept, ...added].sort((a, b) => byCreatedAt(a.request, b.request)),
        openId: nextOpenRequest(
            { ids: state.requests.map(panelRequestId), openId: state.openId },
            requests.map(panelRequestId),
        ),
    };
}

interface SdkRequestPanelProps {
    /** Oldest first. */
    requests: readonly PanelRequest[];
    respondingIds: ReadonlySet<string>;
    /** Why the last answer to a question or approval failed, by request id. A new object per failure. */
    responseErrors: ReadonlyMap<string, { message: string }>;
    onRespondApproval: SdkPendingApprovalCardProps["onRespond"];
    onSubmitUserInput: SdkPendingUserInputCardProps["onSubmit"];
    /** Rejects when the answer wasn't taken. */
    onAnswerSecret: (requestId: string, reply: SecretRequestReply) => Promise<void>;
    onOpenUrl: (url: string) => void;
}

/**
 * What the agent waits for, coming out from behind the input box: one request open, the others as
 * a line each. Mounted without requests too, so that it can tell which ones arrive.
 */
export function SdkRequestPanel({
    requests,
    respondingIds,
    responseErrors,
    onRespondApproval,
    onSubmitUserInput,
    onAnswerSecret,
    onOpenUrl,
}: SdkRequestPanelProps) {
    const [state, setState] = useState(() => initialState(requests));
    if (state.requests !== requests) setState(withRequests(state, requests));
    const { entries, openId } = state;
    /** By card key: a key's form keeps its own error, this is for its line. */
    const [secretErrors, setSecretErrors] = useState<ReadonlyMap<string, string>>(() => new Map());

    const panelRef = useRef<HTMLDivElement>(null);
    /** A button that gets disabled loses the focus before its request goes. */
    const lastFocusedRef = useRef<string | null>(null);

    const setOpen = (id: string | null) => setState((current) => ({ ...current, openId: id }));

    /** Opens a request whose answer failed, unless the owner is busy in another one. */
    const showFailed = (id: string) => {
        const busyIn = formWithFocus(panelRef.current);
        if (busyIn !== null && busyIn !== id) return;
        setState((current) => {
            const isThere = current.entries.some(
                (entry) => entry.leaving === null && entryId(entry) === id,
            );
            return isThere ? { ...current, openId: id } : current;
        });
    };

    const seenErrorsRef = useRef(responseErrors);
    useEffect(() => {
        const seen = seenErrorsRef.current;
        seenErrorsRef.current = responseErrors;
        for (const [id, error] of responseErrors) {
            if (seen.get(id) !== error) showFailed(id);
        }
    }, [responseErrors]);

    const seenRequestsRef = useRef(requests);
    useLayoutEffect(() => {
        const seen = seenRequestsRef.current;
        seenRequestsRef.current = requests;
        const focused = lastFocusedRef.current;
        if (focused === null) return;
        const isGone = (id: string) => !requests.some((request) => panelRequestId(request) === id);
        const before = seen.find((request) => panelRequestId(request) === focused);
        const now = requests.find((request) => panelRequestId(request) === focused);
        if (!before || (now && formKey(now) === formKey(before))) return;
        lastFocusedRef.current = null;
        const panel = panelRef.current;
        const active = document.activeElement;
        const isFree = !active || active === document.body || requestWithFocus(panel) === focused;
        if (!isFree) return;
        const headers = Array.from(
            panel?.querySelectorAll<HTMLElement>("[data-request-header]") ?? [],
        ).filter((header) => !isGone(header.dataset.requestHeader ?? ""));
        const nextId = now ? focused : openId;
        const next = headers.find((header) => header.dataset.requestHeader === nextId);
        const prompt = panel
            ?.closest("[data-sdk-chat-pane]")
            ?.querySelector<HTMLElement>("textarea[aria-label='Prompt input']");
        (next ?? headers[0] ?? prompt)?.focus();
    }, [requests, openId]);

    const answerSecret = async (cardKey: string, id: string, reply: SecretRequestReply) => {
        setSecretErrors((current) => {
            const next = new Map(current);
            next.delete(cardKey);
            return next;
        });
        try {
            await onAnswerSecret(id, reply);
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            setSecretErrors((current) => new Map(current).set(cardKey, message));
            showFailed(id);
            throw err;
        }
    };

    const renderForm = ({ request, leaving }: PanelEntry): ReactNode => {
        const disabled = leaving !== null;
        switch (request.kind) {
            case "approval":
                return (
                    <SdkPendingApprovalCard
                        request={request}
                        isResponding={respondingIds.has(request.requestId)}
                        disabled={disabled}
                        error={responseErrors.get(request.requestId)?.message}
                        onRespond={onRespondApproval}
                    />
                );
            case "user_input":
                return (
                    <SdkPendingUserInputCard
                        request={request}
                        isResponding={respondingIds.has(request.requestId)}
                        disabled={disabled}
                        error={responseErrors.get(request.requestId)?.message}
                        onSubmit={onSubmitUserInput}
                    />
                );
            case "secret_request": {
                const cardKey = secretCardKey(request);
                return (
                    <SdkSecretRequestCard
                        key={cardKey}
                        request={request}
                        disabled={disabled}
                        onAnswer={(id, reply) => answerSecret(cardKey, id, reply)}
                        onOpenUrl={onOpenUrl}
                    />
                );
            }
        }
    };

    if (entries.length === 0) return null;
    return (
        // As far in as the input box's corners are round, so that it meets a straight edge.
        <div
            ref={panelRef}
            data-testid="sdk-pending-requests-dock"
            className={cn(
                "border-foreground/8 mx-8 max-h-[60vh] min-h-0 overflow-y-auto overscroll-contain rounded-t-2xl border border-b-0",
                REQUEST_PANEL_FILL,
            )}>
            {entries.map((entry, index) => {
                const id = entryId(entry);
                const error =
                    entry.request.kind === "secret_request"
                        ? secretErrors.get(secretCardKey(entry.request))
                        : responseErrors.get(id)?.message;
                return (
                    <Reveal
                        key={id}
                        open={entry.leaving === null}
                        appear={entry.arrived}
                        onClosed={() =>
                            setState((current) => ({
                                ...current,
                                entries: current.entries.filter(
                                    (other) => other.leaving === null || entryId(other) !== id,
                                ),
                            }))
                        }>
                        <PanelRequestRow
                            request={entry.request}
                            open={entry.leaving ? entry.leaving.open : openId === id}
                            divided={index > 0}
                            error={error}
                            onToggle={() => setOpen(openId === id ? null : id)}
                            onFocus={() => {
                                lastFocusedRef.current = id;
                            }}>
                            {renderForm(entry)}
                        </PanelRequestRow>
                    </Reveal>
                );
            })}
        </div>
    );
}

/** The part of the panel with the focus. A menu opened from it is drawn elsewhere and counts, too. */
function focusedIn(panel: HTMLElement | null, selector: string): HTMLElement | null {
    const active = document.activeElement;
    const menuButton = active?.closest("[role='menu']")?.getAttribute("aria-labelledby");
    const origin = menuButton ? document.getElementById(menuButton) : active;
    const found = origin?.closest<HTMLElement>(selector) ?? null;
    return found && panel?.contains(found) ? found : null;
}

const formWithFocus = (panel: HTMLElement | null) =>
    focusedIn(panel, "[data-request-form]")?.dataset.requestForm ?? null;

const requestWithFocus = (panel: HTMLElement | null) =>
    focusedIn(panel, "[data-request]")?.dataset.request ?? null;

function PanelRequestRow({
    request,
    open,
    divided,
    error,
    onToggle,
    onFocus,
    children,
}: {
    request: PanelRequest;
    open: boolean;
    /** There is another request above it. */
    divided: boolean;
    error: string | undefined;
    onToggle: () => void;
    onFocus: (event: FocusEvent) => void;
    children: ReactNode;
}) {
    const formId = useId();
    const id = panelRequestId(request);
    const { title, summary } = panelRequestHeading(request);
    return (
        <div
            data-request={id}
            onFocus={onFocus}
            className={cn(divided && "border-foreground/8 border-t")}>
            <button
                type="button"
                data-request-header={id}
                aria-expanded={open}
                aria-controls={formId}
                title={title}
                onClick={onToggle}
                className={cn(
                    "group focus-visible:ring-foreground/28 flex w-full items-center gap-2 rounded-2xl py-[11px] text-left text-[12.5px] leading-[19px] focus-visible:ring-1 focus-visible:outline-none focus-visible:ring-inset",
                    REQUEST_SIDES,
                )}>
                <RequestIcon kind={request.kind} />
                <span className="text-foreground max-w-full min-w-0 truncate font-semibold">
                    {title}
                </span>
                <span
                    aria-hidden={open}
                    className={cn(
                        "min-w-0 flex-1 truncate transition-opacity duration-250 motion-reduce:transition-none",
                        error ? "text-destructive" : "text-muted-foreground",
                        open && "opacity-0",
                    )}>
                    {error ?? summary}
                </span>
                <PanelIcon
                    className={cn(
                        "text-muted-foreground group-hover:text-foreground transition-transform",
                        revealTiming(open),
                        !open && "rotate-180",
                    )}>
                    <path d="m4 6 4 4 4-4" />
                </PanelIcon>
            </button>
            <Reveal open={open} keepMounted>
                <div id={formId} data-request-form={id}>
                    {children}
                </div>
            </Reveal>
        </div>
    );
}

function RequestIcon({ kind }: { kind: PanelRequest["kind"] }) {
    return (
        <PanelIcon className="text-accent">
            {kind === "user_input" ? (
                <>
                    <circle cx="8" cy="8" r="6.3" />
                    <path d="M6.2 6.2a1.9 1.9 0 1 1 2.7 1.7c-.6.3-.9.7-.9 1.3M8 11.4v.1" />
                </>
            ) : kind === "approval" ? (
                <>
                    <rect x="1.8" y="3" width="12.4" height="10" rx="2" />
                    <path d="m4.6 6.2 2 1.8-2 1.8M8.4 10h2.8" />
                </>
            ) : (
                <>
                    <circle cx="5.2" cy="10.8" r="3" />
                    <path d="m7.4 8.6 6-6M11 5l2 2" />
                </>
            )}
        </PanelIcon>
    );
}

function PanelIcon({ className, children }: { className: string; children: ReactNode }) {
    return (
        <svg
            aria-hidden="true"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={cn("size-3.5 shrink-0", className)}>
            {children}
        </svg>
    );
}
