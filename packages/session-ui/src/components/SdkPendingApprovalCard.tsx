// Adapted from t3code (MIT, https://github.com/pingdotgg/t3code, 33ee8713): apps/web/src/components/chat/ComposerPendingApprovalActions.tsx
import { memo, useState } from "react";
import { DropdownMenu } from "radix-ui";
import type { SdkApprovalDecision, SdkPendingApprovalRequest } from "@taskflow/shared";
import { cn } from "../utils/cn";
import {
    REQUEST_FIELD,
    REQUEST_MAIN_BUTTON,
    REQUEST_SECOND_BUTTON,
    REQUEST_SIDES,
    RequestFormFooter,
} from "./request-form";

const DECISION_LABELS: Record<SdkApprovalDecision, string> = {
    allow_once: "Allow once",
    allow_session: "Allow for session",
    allow_always: "Always allow",
    deny: "Deny",
};

export interface SdkPendingApprovalCardProps {
    request: SdkPendingApprovalRequest;
    isResponding?: boolean;
    disabled?: boolean;
    /** Why the last answer didn't go through. */
    error?: string | null;
    onRespond: (
        requestId: string,
        decision: SdkApprovalDecision,
        feedback?: string,
    ) => Promise<void> | void;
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

    // The main button is the last one, as in the other requests.
    primary.sort((a, b) => Number(b === "deny") - Number(a === "deny"));

    return { primary, overflow };
}

export const SdkPendingApprovalCard = memo(function SdkPendingApprovalCard({
    request,
    isResponding = false,
    disabled = false,
    error,
    onRespond,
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
    // It is drawn outside the form, so it doesn't go away with it.
    if (isDisabled && menuOpen) setMenuOpen(false);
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
        <section aria-label={request.title}>
            <div className={cn("space-y-2 pt-px", REQUEST_SIDES)}>
                {request.command ? (
                    <pre className="bg-background text-foreground m-0 max-h-32 overflow-auto rounded-lg px-[11px] py-2 font-mono text-xs break-words whitespace-pre-wrap">
                        {request.command}
                    </pre>
                ) : null}

                {request.filePath ? (
                    <div className="text-muted-foreground font-mono text-xs break-all">
                        {request.filePath}
                    </div>
                ) : null}

                {request.detail ? (
                    <p className="text-muted-foreground m-0 text-xs leading-relaxed break-words whitespace-pre-wrap">
                        {request.detail}
                    </p>
                ) : null}

                {request.detailTruncated ? (
                    <p className="text-warning m-0 text-xs">
                        Request details were truncated due to size limits.
                    </p>
                ) : null}

                {showReason && canSendFeedback ? (
                    <input
                        type="text"
                        value={reason}
                        onChange={(event) => setReason(event.target.value)}
                        placeholder="Optional reason when denying…"
                        aria-label="Deny reason"
                        disabled={isDisabled}
                        className={REQUEST_FIELD}
                    />
                ) : null}
            </div>

            <RequestFormFooter error={error} className="flex-wrap justify-start">
                {overflow.length > 0 ? (
                    <DropdownMenu.Root open={menuOpen} onOpenChange={setMenuOpen}>
                        <DropdownMenu.Trigger asChild>
                            <button
                                type="button"
                                disabled={isDisabled}
                                aria-label="More approval options"
                                className={REQUEST_SECOND_BUTTON}>
                                •••
                            </button>
                        </DropdownMenu.Trigger>
                        <DropdownMenu.Portal>
                            {/* The look of the menus in `ui`, which can't be imported here. */}
                            <DropdownMenu.Content
                                side="top"
                                align="start"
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
                {canSendFeedback ? (
                    <button
                        type="button"
                        disabled={isDisabled}
                        onClick={() => setShowReason((prev) => !prev)}
                        className="text-muted-foreground hover:text-foreground focus-visible:ring-ring h-8 rounded-lg px-1.5 text-xs transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50">
                        {showReason ? "Hide reason" : "Add deny reason"}
                    </button>
                ) : null}
                <div className="ml-auto flex items-center gap-2">
                    {primary.map((decision) => (
                        <button
                            key={decision}
                            type="button"
                            disabled={isDisabled}
                            onClick={() => handleDecision(decision)}
                            className={
                                decision === "deny" ? REQUEST_SECOND_BUTTON : REQUEST_MAIN_BUTTON
                            }>
                            {DECISION_LABELS[decision]}
                        </button>
                    ))}
                </div>
            </RequestFormFooter>
        </section>
    );
});
