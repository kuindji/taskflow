// Adapted from t3code (MIT, https://github.com/pingdotgg/t3code, 33ee8713): apps/web/src/components/chat/ProposedPlanCard.tsx
import { memo, useCallback, useEffect, useRef, useState } from "react";
import type {
    SdkApprovalDecision,
    SdkPendingApprovalRequest,
    SdkProposedPlanItem,
} from "@taskflow/shared";
import { SdkMarkdown } from "../markdown/SdkMarkdown";
import { cn } from "../utils/cn";

function extractPlanTitle(markdown: string): string {
    const match = /^#{1,3}[ \t]+(.+?)[ \t]*#*$/m.exec(markdown);
    return match?.[1]?.trim() || "Proposed plan";
}

function buildCollapsedPreview(markdown: string, maxLines = 10): string {
    const lines = markdown.split(/\r\n?|\n/);
    if (lines.length <= maxLines) return markdown;
    return lines.slice(0, maxLines).join("\n");
}

export interface SdkProposedPlanCardProps {
    item: SdkProposedPlanItem;
    pendingPlanApproval?: SdkPendingApprovalRequest;
    isResponding?: boolean;
    loadingDetail?: boolean;
    onOpenFile?: (path: string, line?: number) => void;
    onLoadFullMarkdown?: () => void;
    onRespondPlanApproval?: (
        requestId: string,
        decision: SdkApprovalDecision,
        feedback?: string,
    ) => Promise<void> | void;
    className?: string;
}

export const SdkProposedPlanCard = memo(function SdkProposedPlanCard({
    item,
    pendingPlanApproval,
    isResponding = false,
    loadingDetail = false,
    onOpenFile,
    onLoadFullMarkdown,
    onRespondPlanApproval,
    className,
}: SdkProposedPlanCardProps) {
    const [expanded, setExpanded] = useState(false);
    const [copied, setCopied] = useState(false);
    const [prevApprovalRequestId, setPrevApprovalRequestId] = useState(
        pendingPlanApproval?.requestId ?? null,
    );
    const [requestingChanges, setRequestingChanges] = useState(false);
    const [feedback, setFeedback] = useState("");
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const currentApprovalRequestId = pendingPlanApproval?.requestId ?? null;
    if (prevApprovalRequestId !== currentApprovalRequestId) {
        setPrevApprovalRequestId(currentApprovalRequestId);
        setRequestingChanges(false);
        setFeedback("");
    }

    useEffect(() => {
        return () => {
            if (timerRef.current !== null) clearTimeout(timerRef.current);
        };
    }, []);

    const title = extractPlanTitle(item.markdown);
    const lineCount = item.markdown.split(/\r\n?|\n/).length;
    const canCollapse = !item.streaming && (item.markdown.length > 900 || lineCount > 20);
    const isCollapsed = canCollapse && !expanded;
    const displayedMarkdown = isCollapsed ? buildCollapsedPreview(item.markdown) : item.markdown;

    const handleCopy = useCallback(() => {
        if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
            return;
        }
        void navigator.clipboard.writeText(item.markdown).then(
            () => {
                setCopied(true);
                if (timerRef.current !== null) clearTimeout(timerRef.current);
                timerRef.current = setTimeout(() => {
                    timerRef.current = null;
                    setCopied(false);
                }, 1500);
            },
            () => {},
        );
    }, [item.markdown]);

    const statusBadgeClass =
        item.status === "approved"
            ? "bg-[color-mix(in_srgb,var(--ansi-green,var(--success))_14%,var(--card))] text-[var(--ansi-green,var(--success))]"
            : item.status === "rejected"
              ? "bg-[color-mix(in_srgb,var(--ansi-red,var(--destructive))_14%,var(--card))] text-[var(--ansi-red,var(--destructive))]"
              : "bg-[color-mix(in_srgb,var(--ansi-magenta,var(--accent))_14%,var(--card))] text-[var(--ansi-magenta,var(--accent))]";

    const statusLabel =
        item.status === "approved"
            ? "Approved"
            : item.status === "rejected"
              ? "Changes requested"
              : "Plan";

    const canApprovePlan =
        pendingPlanApproval !== undefined &&
        pendingPlanApproval.requestKind === "plan" &&
        onRespondPlanApproval !== undefined;
    const allowApproveButton = canApprovePlan && pendingPlanApproval.options.includes("allow_once");
    const allowRejectButton = canApprovePlan && pendingPlanApproval.options.includes("deny");
    const canSendFeedback = allowRejectButton && pendingPlanApproval.supportsFeedback === true;
    const approvalDetailText =
        pendingPlanApproval?.detail &&
        pendingPlanApproval.detail.trim().length > 0 &&
        pendingPlanApproval.detail.trim() !== item.markdown.trim()
            ? pendingPlanApproval.detail
            : undefined;
    const hasApprovalScope =
        canApprovePlan &&
        Boolean(pendingPlanApproval.command || pendingPlanApproval.filePath || approvalDetailText);

    return (
        <section
            aria-label={title}
            className={cn(
                "rounded-xl border border-[color-mix(in_srgb,var(--ansi-magenta,var(--accent))_32%,var(--border))] border-l-[3px] border-l-[var(--ansi-magenta,var(--accent))] bg-[color-mix(in_srgb,var(--ansi-magenta,var(--accent))_6%,var(--card))] p-4 shadow-sm",
                className,
            )}>
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                    <span
                        className={cn(
                            "shrink-0 rounded-md px-2 py-0.5 text-xs font-medium",
                            statusBadgeClass,
                        )}>
                        {statusLabel}
                    </span>
                    <h3 className="text-foreground m-0 truncate text-sm font-medium">{title}</h3>
                </div>
                <button
                    type="button"
                    onClick={handleCopy}
                    aria-label={copied ? "Copied plan" : "Copy plan"}
                    className="border-border bg-secondary/60 text-foreground hover:bg-secondary focus-visible:ring-ring rounded-md border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none">
                    {copied ? "Copied" : "Copy"}
                </button>
            </div>

            <div className="mt-3">
                <div className={cn("relative", isCollapsed && "max-h-72 overflow-hidden")}>
                    <SdkMarkdown
                        text={displayedMarkdown}
                        isStreaming={item.streaming}
                        onOpenFile={onOpenFile}
                    />
                    {isCollapsed ? (
                        <div className="from-card/95 via-card/75 pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t to-transparent" />
                    ) : null}
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-2">
                    {canCollapse ? (
                        <button
                            type="button"
                            onClick={() => setExpanded((prev) => !prev)}
                            className="border-border bg-secondary/50 text-foreground hover:bg-secondary rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors">
                            {expanded ? "Collapse plan" : "Expand plan"}
                        </button>
                    ) : null}

                    {item.markdownTruncated ? (
                        item.streaming ? (
                            <span className="text-muted-foreground text-xs italic">
                                Plan truncated while streaming — full plan available once finished
                            </span>
                        ) : onLoadFullMarkdown ? (
                            <button
                                type="button"
                                disabled={loadingDetail}
                                onClick={onLoadFullMarkdown}
                                className="text-accent hover:text-accent/80 text-xs font-medium disabled:opacity-50">
                                {loadingDetail ? "Loading…" : "Load full plan"}
                            </button>
                        ) : null
                    ) : null}
                </div>
            </div>

            {canApprovePlan ? (
                <div className="border-border/60 mt-4 border-t pt-3">
                    {hasApprovalScope ? (
                        <div className="border-warning/30 bg-secondary/40 mb-3 space-y-1.5 rounded-lg border p-2.5 text-xs">
                            <div className="text-warning font-medium">
                                {pendingPlanApproval.title || "Approval scope"}
                            </div>
                            {pendingPlanApproval.command ? (
                                <pre className="border-border/60 bg-background/70 text-foreground m-0 max-h-28 overflow-auto rounded border px-2 py-1.5 font-mono text-xs break-words whitespace-pre-wrap">
                                    {pendingPlanApproval.command}
                                </pre>
                            ) : null}
                            {pendingPlanApproval.filePath ? (
                                <div className="text-muted-foreground font-mono break-all">
                                    {pendingPlanApproval.filePath}
                                </div>
                            ) : null}
                            {approvalDetailText ? (
                                <p className="text-muted-foreground m-0 leading-relaxed break-words whitespace-pre-wrap">
                                    {approvalDetailText}
                                </p>
                            ) : null}
                        </div>
                    ) : null}
                    {pendingPlanApproval.detailTruncated ? (
                        <p className="text-warning mb-2.5 text-xs">
                            Request details were truncated due to size limits.
                        </p>
                    ) : null}
                    {requestingChanges && canSendFeedback ? (
                        <div className="mb-3 space-y-2">
                            <textarea
                                value={feedback}
                                onChange={(event) => setFeedback(event.target.value)}
                                placeholder="Describe the changes you want to this plan…"
                                aria-label="Plan feedback"
                                rows={3}
                                disabled={isResponding}
                                className="border-border bg-background text-foreground placeholder:text-muted-foreground focus-visible:ring-ring w-full resize-y rounded-lg border px-3 py-2 text-base focus-visible:ring-2 focus-visible:outline-none sm:text-sm"
                            />
                            <div className="flex items-center justify-end gap-2">
                                <button
                                    type="button"
                                    disabled={isResponding}
                                    onClick={() => setRequestingChanges(false)}
                                    className="border-border bg-secondary/50 text-foreground hover:bg-secondary min-h-[44px] rounded-lg border px-3.5 py-2 text-sm font-medium">
                                    Cancel
                                </button>
                                <button
                                    type="button"
                                    disabled={isResponding}
                                    onClick={() => {
                                        const trimmed = feedback.trim();
                                        void onRespondPlanApproval(
                                            pendingPlanApproval.requestId,
                                            "deny",
                                            trimmed.length > 0 ? trimmed : undefined,
                                        );
                                    }}
                                    className="bg-destructive text-destructive-foreground hover:bg-destructive/90 min-h-[44px] rounded-lg px-3.5 py-2 text-sm font-medium disabled:opacity-50">
                                    Send feedback
                                </button>
                            </div>
                        </div>
                    ) : null}

                    {!requestingChanges ? (
                        <div className="flex flex-wrap items-center gap-2">
                            {allowApproveButton ? (
                                <button
                                    type="button"
                                    disabled={isResponding}
                                    onClick={() =>
                                        void onRespondPlanApproval(
                                            pendingPlanApproval.requestId,
                                            "allow_once",
                                        )
                                    }
                                    className="bg-success text-success-foreground hover:bg-success/90 focus-visible:ring-ring inline-flex min-h-[44px] flex-1 items-center justify-center rounded-lg px-4 py-2 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50">
                                    Approve &amp; implement
                                </button>
                            ) : null}
                            {allowRejectButton ? (
                                <button
                                    type="button"
                                    disabled={isResponding}
                                    onClick={() => {
                                        if (canSendFeedback) {
                                            setRequestingChanges(true);
                                        } else {
                                            void onRespondPlanApproval(
                                                pendingPlanApproval.requestId,
                                                "deny",
                                            );
                                        }
                                    }}
                                    className="border-border bg-secondary/60 text-foreground hover:bg-secondary focus-visible:ring-ring inline-flex min-h-[44px] flex-1 items-center justify-center rounded-lg border px-4 py-2 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50">
                                    {canSendFeedback ? "Request changes" : "Reject plan"}
                                </button>
                            ) : null}
                        </div>
                    ) : null}
                </div>
            ) : null}
        </section>
    );
});
