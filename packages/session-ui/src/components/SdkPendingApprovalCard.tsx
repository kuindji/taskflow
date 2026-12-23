// Adapted from t3code (MIT, https://github.com/pingdotgg/t3code, 33ee8713): apps/web/src/components/chat/ComposerPendingApprovalActions.tsx
import { memo, useState } from "react";
import { DropdownMenu } from "radix-ui";
import type { SdkApprovalDecision, SdkPendingApprovalRequest } from "@taskflow/shared";
import { cn } from "../utils/cn";

const DECISION_LABELS: Record<SdkApprovalDecision, string> = {
    allow_once: "Allow once",
    allow_session: "Allow for session",
    allow_always: "Always allow",
    deny: "Deny",
};

const REQUEST_KIND_LABELS: Record<SdkPendingApprovalRequest["requestKind"], string> = {
    command: "Command approval",
    file_change: "File edit approval",
    file_read: "File read approval",
    tool: "Tool approval",
    permission: "Permission request",
    plan: "Plan approval",
};

export interface SdkPendingApprovalCardProps {
    request: SdkPendingApprovalRequest;
    isResponding?: boolean;
    disabled?: boolean;
    onRespond: (
        requestId: string,
        decision: SdkApprovalDecision,
        feedback?: string,
    ) => Promise<void> | void;
    className?: string;
}

function splitApprovalOptions(options: readonly SdkApprovalDecision[]): {
    primary: SdkApprovalDecision[];
    overflow: SdkApprovalDecision[];
} {
    const unique: SdkApprovalDecision[] = [];
    for (const option of options) {
        if (!unique.includes(option)) {
            unique.push(option);
        }
    }

    const primary: SdkApprovalDecision[] = [];
    const overflow: SdkApprovalDecision[] = [];

    const hasAllowOnce = unique.includes("allow_once");
    const allowOptions = unique.filter((opt) => opt !== "deny");
    const primaryAllow: SdkApprovalDecision | undefined = hasAllowOnce
        ? "allow_once"
        : allowOptions[0];

    for (const option of unique) {
        if (option === "deny" || option === primaryAllow) {
            primary.push(option);
        } else {
            overflow.push(option);
        }
    }

    // Present primary allow before deny for consistent touch ergonomics.
    primary.sort((a, b) => {
        if (a === "deny") return 1;
        if (b === "deny") return -1;
        return 0;
    });

    return { primary, overflow };
}

export const SdkPendingApprovalCard = memo(function SdkPendingApprovalCard({
    request,
    isResponding = false,
    disabled = false,
    onRespond,
    className,
}: SdkPendingApprovalCardProps) {
    const [prevRequestId, setPrevRequestId] = useState(request.requestId);
    const [showReason, setShowReason] = useState(false);
    const [reason, setReason] = useState("");
    const [menuOpen, setMenuOpen] = useState(false);

    if (prevRequestId !== request.requestId) {
        setPrevRequestId(request.requestId);
        setShowReason(false);
        setReason("");
        setMenuOpen(false);
    }

    const { primary, overflow } = splitApprovalOptions(request.options);
    const isDisabled = disabled || isResponding;
    const hasDeny = request.options.includes("deny");
    const canSendFeedback = hasDeny && request.supportsFeedback === true;

    const handleDecision = (decision: SdkApprovalDecision) => {
        if (isDisabled) return;
        const trimmedReason = reason.trim();
        const feedback =
            canSendFeedback && decision === "deny" && trimmedReason.length > 0
                ? trimmedReason
                : undefined;
        setMenuOpen(false);
        void onRespond(request.requestId, decision, feedback);
    };

    return (
        <section
            aria-label={request.title}
            className={cn(
                "rounded-xl border border-[color-mix(in_srgb,var(--ansi-yellow,var(--warning))_34%,var(--border))] border-l-[3px] border-l-[var(--ansi-yellow,var(--warning))] bg-[color-mix(in_srgb,var(--ansi-yellow,var(--warning))_6%,var(--card))] p-3.5 shadow-sm",
                className,
            )}>
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                    <span className="shrink-0 rounded-md bg-[color-mix(in_srgb,var(--ansi-yellow,var(--warning))_14%,var(--card))] px-2 py-0.5 text-xs font-semibold text-[var(--ansi-yellow,var(--warning))]">
                        {REQUEST_KIND_LABELS[request.requestKind]}
                    </span>
                    <h4 className="text-foreground m-0 truncate text-sm font-medium">
                        {request.title}
                    </h4>
                </div>
                {canSendFeedback ? (
                    <button
                        type="button"
                        disabled={isDisabled}
                        onClick={() => setShowReason((prev) => !prev)}
                        className="text-muted-foreground hover:text-foreground text-xs underline-offset-2 hover:underline disabled:opacity-50">
                        {showReason ? "Hide reason" : "Add deny reason"}
                    </button>
                ) : null}
            </div>

            {request.command ? (
                <pre className="border-border/60 bg-secondary/50 text-foreground mt-2.5 mb-0 max-h-32 overflow-auto rounded-md border px-2.5 py-2 font-mono text-xs break-words whitespace-pre-wrap">
                    {request.command}
                </pre>
            ) : null}

            {request.filePath ? (
                <div className="text-muted-foreground mt-2 font-mono text-xs break-all">
                    {request.filePath}
                </div>
            ) : null}

            {request.detail ? (
                <p className="text-muted-foreground mt-2 mb-0 text-xs leading-relaxed break-words whitespace-pre-wrap">
                    {request.detail}
                </p>
            ) : null}

            {request.detailTruncated ? (
                <p className="text-warning mt-1.5 mb-0 text-xs">
                    Request details were truncated due to size limits.
                </p>
            ) : null}

            {showReason && canSendFeedback ? (
                <div className="mt-2.5">
                    <input
                        type="text"
                        value={reason}
                        onChange={(event) => setReason(event.target.value)}
                        placeholder="Optional reason when denying…"
                        aria-label="Deny reason"
                        disabled={isDisabled}
                        className="border-border bg-background text-foreground placeholder:text-muted-foreground focus-visible:ring-ring min-h-[44px] w-full rounded-lg border px-3 py-2 text-base focus-visible:ring-2 focus-visible:outline-none sm:text-sm"
                    />
                </div>
            ) : null}

            <div className="mt-3 flex flex-wrap items-center gap-2">
                {primary.map((decision) => {
                    const isDeny = decision === "deny";
                    return (
                        <button
                            key={decision}
                            type="button"
                            disabled={isDisabled}
                            onClick={() => handleDecision(decision)}
                            className={cn(
                                "focus-visible:ring-ring inline-flex min-h-[44px] flex-1 items-center justify-center rounded-lg px-3.5 py-2 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50",
                                isDeny
                                    ? "border-border bg-secondary/60 text-foreground hover:bg-destructive/15 hover:text-destructive border"
                                    : "bg-success text-success-foreground hover:bg-success/90",
                            )}>
                            {DECISION_LABELS[decision]}
                        </button>
                    );
                })}

                {overflow.length > 0 ? (
                    <DropdownMenu.Root open={menuOpen} onOpenChange={setMenuOpen}>
                        <DropdownMenu.Trigger asChild>
                            <button
                                type="button"
                                disabled={isDisabled}
                                aria-label="More approval options"
                                className="border-border bg-secondary/60 text-foreground hover:bg-secondary focus-visible:ring-ring inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-lg border px-2.5 text-sm font-semibold transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50">
                                •••
                            </button>
                        </DropdownMenu.Trigger>
                        <DropdownMenu.Portal>
                            {/* The look of the menus in `ui`, which can't be imported here. */}
                            <DropdownMenu.Content
                                side="top"
                                align="end"
                                sideOffset={6}
                                className="bg-card text-card-foreground border-foreground/11 overlay-shadow data-[state=open]:animate-in fade-in-0 ease-quiet motion-safe:data-[side=bottom]:slide-in-from-top-[3px] motion-safe:data-[side=left]:slide-in-from-right-[3px] motion-safe:data-[side=right]:slide-in-from-left-[3px] motion-safe:data-[side=top]:slide-in-from-bottom-[3px] z-50 min-w-[180px] rounded-lg border p-1 duration-130">
                                {overflow.map((decision) => (
                                    <DropdownMenu.Item
                                        key={decision}
                                        disabled={isDisabled}
                                        onSelect={() => handleDecision(decision)}
                                        className="hover:bg-foreground/8 focus:bg-foreground/8 flex min-h-[44px] cursor-pointer items-center rounded-[5px] px-2 py-[5px] text-xs outline-none select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50">
                                        {DECISION_LABELS[decision]}
                                    </DropdownMenu.Item>
                                ))}
                            </DropdownMenu.Content>
                        </DropdownMenu.Portal>
                    </DropdownMenu.Root>
                ) : null}
            </div>
        </section>
    );
});
