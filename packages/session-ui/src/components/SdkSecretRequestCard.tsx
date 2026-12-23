// Ported from t3code (MIT): apps/web/src/components/chat/SecretRequestCard.tsx at 38ca159 (the reveal button and the emptied fields while an answer is sent, without secret providers).
import { memo, useId, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import {
    secretRequestInputs,
    secretRequestReasonParts,
    type SdkSecretRequestItem,
    type SecretRequestInput,
    type SecretRequestReply,
} from "@taskflow/shared";
import { secretSaveReply, typedSecret, type SecretDraft } from "../requests/secret-requests";
import { cn } from "../utils/cn";

const ACCESS_NOTE =
    "Kept out of the chat, in a private file this agent's commands can read for 24 hours";

const BUTTON_CLASS =
    "focus-visible:ring-ring inline-flex min-h-[44px] items-center justify-center rounded-lg px-4 py-2 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50";
const PRIMARY_BUTTON_CLASS = `${BUTTON_CLASS} bg-accent text-accent-foreground hover:bg-accent/90`;
const SECONDARY_BUTTON_CLASS = `${BUTTON_CLASS} border-border bg-secondary/60 text-foreground hover:bg-secondary border`;

interface SdkSecretRequestCardProps {
    request: SdkSecretRequestItem;
    /** Rejects when the answer wasn't taken; the card then says why. */
    onAnswer: (requestId: string, reply: SecretRequestReply) => Promise<void>;
    onOpenUrl: (url: string) => void;
}

/** An agent's request for a key, or an answer to one that may not have arrived. */
export const SdkSecretRequestCard = memo(function SdkSecretRequestCard({
    request,
    onAnswer,
    onOpenUrl,
}: SdkSecretRequestCardProps) {
    const formId = useId();
    const [draft, setDraft] = useState<SecretDraft>({});
    const [sending, setSending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // Enter and a click can both submit before a render.
    const inFlight = useRef(false);

    const isUnconfirmed = request.status !== "pending";
    const inputs = secretRequestInputs(request);
    const isSingle = request.fields === undefined;
    const saveReply = secretSaveReply(inputs, draft);
    const errorId = `${formId}-error`;
    const inputId = (index: number) => `${formId}-${index}`;

    const send = async (reply: SecretRequestReply) => {
        if (inFlight.current) return;
        inFlight.current = true;
        setSending(true);
        setError(null);
        // A password field that leaves the page with text in it can prompt to save a login.
        const typed = draft;
        setDraft({});
        try {
            await onAnswer(request.id, reply);
        } catch (err) {
            setDraft(typed);
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            inFlight.current = false;
            setSending(false);
        }
    };

    const fields = inputs.map((input, index) => (
        <SecretField
            key={input.key}
            id={inputId(index)}
            input={input}
            showLabel={!isSingle}
            value={typedSecret(draft, input.key)}
            disabled={sending}
            describedBy={error !== null ? errorId : undefined}
            onChange={(value) => setDraft((current) => ({ ...current, [input.key]: value }))}
        />
    ));

    return (
        <form
            aria-label={`Key request: ${request.label}`}
            autoComplete="off"
            onSubmit={(event) => {
                event.preventDefault();
                if (isUnconfirmed) void send({ type: "resend" });
                else if (saveReply) void send(saveReply);
            }}
            className="rounded-xl border border-l-[3px] border-[color-mix(in_srgb,var(--ansi-cyan,var(--accent))_34%,var(--border))] border-l-[var(--ansi-cyan,var(--accent))] bg-[color-mix(in_srgb,var(--ansi-cyan,var(--accent))_6%,var(--card))] p-3.5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <div className="flex min-w-0 items-center gap-2">
                    <KeyIcon className="size-4 shrink-0 text-[var(--ansi-cyan,var(--accent))]" />
                    {isSingle && !isUnconfirmed ? (
                        <label
                            htmlFor={inputId(0)}
                            className="text-foreground min-w-0 text-sm font-medium break-words">
                            {request.label}
                        </label>
                    ) : (
                        <span className="text-foreground min-w-0 text-sm font-medium break-words">
                            {request.label}
                        </span>
                    )}
                </div>
                {isUnconfirmed ? null : (
                    <span
                        title={ACCESS_NOTE}
                        className="text-muted-foreground shrink-0 cursor-help text-xs">
                        Agent access for 24h
                    </span>
                )}
            </div>

            {isUnconfirmed ? (
                <p className="text-foreground/85 mt-1.5 mb-0 text-sm">
                    This may not have reached the agent.
                </p>
            ) : (
                <Reason request={request} onOpenUrl={onOpenUrl} />
            )}

            {isSingle || isUnconfirmed ? null : (
                <div className="mt-3 flex flex-col gap-2.5">{fields}</div>
            )}

            <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
                {isSingle && !isUnconfirmed ? (
                    <div className="min-w-48 flex-1">{fields}</div>
                ) : null}
                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        disabled={sending}
                        onClick={() => void send({ type: isUnconfirmed ? "dismiss" : "decline" })}
                        className={SECONDARY_BUTTON_CLASS}>
                        {isUnconfirmed ? "Dismiss" : "Decline"}
                    </button>
                    <button
                        type="submit"
                        disabled={sending || (!isUnconfirmed && !saveReply)}
                        className={PRIMARY_BUTTON_CLASS}>
                        {isUnconfirmed ? "Send again" : "Save"}
                    </button>
                </div>
            </div>

            {error !== null ? (
                <p
                    id={errorId}
                    role="alert"
                    className="text-destructive mt-2 mb-0 text-xs break-words">
                    {error}
                </p>
            ) : null}
        </form>
    );
});

function Reason({
    request,
    onOpenUrl,
}: {
    request: SdkSecretRequestItem;
    onOpenUrl: (url: string) => void;
}) {
    const { before, link, after } = secretRequestReasonParts(request);
    return (
        <p className="text-muted-foreground mt-1.5 mb-0 text-sm leading-relaxed break-words whitespace-pre-line select-text">
            {before}
            {link ? (
                <a
                    href={link.href}
                    title={link.href}
                    onClick={(event) => {
                        event.preventDefault();
                        onOpenUrl(link.href);
                    }}
                    className="text-accent font-medium underline underline-offset-2">
                    {link.host}&nbsp;<span aria-hidden="true">↗</span>
                </a>
            ) : null}
            {after}
        </p>
    );
}

function SecretField({
    id,
    input,
    showLabel,
    value,
    disabled,
    describedBy,
    onChange,
}: {
    id: string;
    input: SecretRequestInput;
    showLabel: boolean;
    value: string;
    disabled: boolean;
    describedBy: string | undefined;
    onChange: (value: string) => void;
}) {
    const [revealed, setRevealed] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);

    const toggleRevealed = () => {
        const field = inputRef.current;
        const start = field?.selectionStart ?? null;
        const end = field?.selectionEnd ?? null;
        flushSync(() => setRevealed((current) => !current));
        // After a click changes a focused input's type, Chromium moves the caret to the start
        // unless the new type is laid out before the selection is restored.
        field?.getBoundingClientRect();
        field?.setSelectionRange(start, end);
    };

    let control: ReactNode = (
        <input
            ref={inputRef}
            id={id}
            // Text masked by CSS would still be read out by a screen reader.
            type={input.secret && !revealed ? "password" : "text"}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            data-1p-ignore
            data-lpignore="true"
            data-bwignore
            placeholder={input.placeholder}
            value={value}
            disabled={disabled}
            aria-describedby={describedBy}
            onChange={(event) => onChange(event.target.value)}
            className={cn(
                "border-border bg-background text-foreground placeholder:text-muted-foreground focus-visible:ring-ring min-h-[44px] w-full rounded-lg border px-3 py-2 text-base focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50 sm:text-sm",
                input.secret && "pr-11",
            )}
        />
    );
    if (input.secret) {
        control = (
            <div className="relative">
                {control}
                <button
                    type="button"
                    aria-label={`Show ${input.label}`}
                    aria-pressed={revealed}
                    disabled={disabled}
                    // Keeps the focus, and the caret, in the input.
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={toggleRevealed}
                    className="text-muted-foreground hover:text-foreground focus-visible:ring-ring absolute inset-y-0 right-0 inline-flex w-11 items-center justify-center rounded-lg focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset disabled:opacity-50">
                    <EyeIcon crossed={revealed} />
                </button>
            </div>
        );
    }
    if (!showLabel) return control;
    return (
        <div className="flex flex-col gap-1">
            <label htmlFor={id} className="text-muted-foreground text-xs font-medium break-words">
                {input.label}
            </label>
            {control}
        </div>
    );
}

function StrokeIcon({ className, children }: { className: string; children: ReactNode }) {
    return (
        <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={className}>
            {children}
        </svg>
    );
}

function KeyIcon({ className }: { className: string }) {
    return (
        <StrokeIcon className={className}>
            <circle cx="7.5" cy="15.5" r="4.5" />
            <path d="M10.7 12.3 20 3M16 7l3 3" />
        </StrokeIcon>
    );
}

function EyeIcon({ crossed }: { crossed: boolean }) {
    return (
        <StrokeIcon className="size-4">
            <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
            <circle cx="12" cy="12" r="3" />
            {crossed ? <path d="M4 4l16 16" /> : null}
        </StrokeIcon>
    );
}
