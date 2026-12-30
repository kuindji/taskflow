import { useState } from "react";
import type { SdkPendingApprovalRequest } from "@taskflow/shared";
import {
    approvalText,
    DECISION_LABELS,
    detailMayClip,
    LISTED_APPROVAL_LINES,
    splitApprovalOptions,
    useApprovalAnswer,
} from "@taskflow/session-ui/core";
import { Button } from "@/components/ui/button";
import { desktopSdkTransport } from "@/lib/sdk-transport";
import { cn } from "@/lib/utils";

/** Under a row: what the agent asks for, and the two usual answers. The others are in the chat. */
export function AttentionApproval({
    backendId,
    request,
    isSettled,
}: {
    backendId: string;
    request: SdkPendingApprovalRequest;
    isSettled: () => boolean;
}) {
    const [expanded, setExpanded] = useState(false);
    const { sending, error, answer } = useApprovalAnswer(desktopSdkTransport(backendId), request);
    const text = approvalText(request);
    // Clamped only where "Show all" is offered, so nothing is hidden without a way to read it.
    const clampable = detailMayClip(text, LISTED_APPROVAL_LINES);

    return (
        <div data-attention-approval="" className="flex flex-col gap-2 pr-3 pb-2.5 pl-7">
            {text && (
                // The padding is outside the clamped text: a cut-off line would show in it.
                <div className="bg-background rounded-md px-2 py-1.5">
                    <pre
                        className={cn(
                            "text-foreground m-0 font-mono text-xs break-words whitespace-pre-wrap select-text",
                            clampable && !expanded && "line-clamp-3",
                        )}>
                        {text}
                    </pre>
                </div>
            )}
            {error && (
                <p role="alert" className="text-destructive m-0 text-xs break-words">
                    {error}
                </p>
            )}
            <div className="flex flex-wrap items-center justify-end gap-1.5">
                {clampable && (
                    <Button
                        variant="ghost"
                        size="sm"
                        aria-expanded={expanded}
                        className="mr-auto -ml-2"
                        onClick={() => setExpanded(!expanded)}>
                        {expanded ? "Show less" : "Show all"}
                    </Button>
                )}
                <div className="flex flex-wrap justify-end gap-1.5">
                    {splitApprovalOptions(request.options).primary.map((decision) => (
                        <Button
                            key={decision}
                            variant={decision === "deny" ? "secondary" : "default"}
                            size="sm"
                            disabled={sending}
                            onClick={() => {
                                if (isSettled()) answer(decision);
                            }}>
                            {DECISION_LABELS[decision]}
                        </Button>
                    ))}
                </div>
            </div>
        </div>
    );
}
