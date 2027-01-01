import { displaySessionStatus, type SessionMode, type SessionRef } from "@taskflow/shared";
import { useSessionStore } from "@/stores/session-store";
import { Badge } from "@/components/ui/badge";
import { IdleDot, StatusDot } from "@/components/ui/status-dot";

/** An agent in one dot, for a collapsed task: grey while it has nothing to show. */
export function SessionDot({ session }: { session: SessionRef }) {
    const status = useSessionStore((s) =>
        displaySessionStatus(
            s.sessionStatus[session.id],
            session.mode,
            s.pendingRequestsBySession[session.id]?.count ?? 0,
        ),
    );
    return (
        <span
            role="img"
            aria-label={`${session.type}, ${status ?? "idle"}`}
            title={session.type}
            className="inline-flex shrink-0">
            {status ? <StatusDot status={status} /> : <IdleDot />}
        </span>
    );
}

interface SessionBadgeProps {
    session: SessionRef;
    mode?: SessionMode;
    pendingCount?: number;
}

export function SessionBadge({ session, mode, pendingCount }: SessionBadgeProps) {
    const status = useSessionStore((s) => s.sessionStatus[session.id]);
    const storePendingCount = useSessionStore(
        (s) => s.pendingRequestsBySession[session.id]?.count ?? 0,
    );
    const effectiveMode = mode ?? session.mode;
    const effectivePendingCount = pendingCount ?? storePendingCount;
    const colorScheme =
        session.type === "claude" ? "claude" : session.type === "shell" ? "shell" : "codex";

    return (
        <Badge variant="outline" colorScheme={colorScheme} className="px-1 py-0 text-xs">
            <StatusDot
                status={displaySessionStatus(status, effectiveMode, effectivePendingCount)}
                className="mr-0.5"
            />
            {session.type}
            {effectiveMode === "sdk" && (
                <span className="bg-background/60 ml-0.5 rounded px-0.5 text-[9px] leading-3 font-semibold uppercase opacity-80">
                    SDK
                </span>
            )}
            {effectiveMode === "sdk" && effectivePendingCount > 0 && (
                <span
                    className="bg-warning/25 text-warning ml-0.5 rounded-full px-1 text-[9px] leading-3 font-semibold"
                    aria-label={`${effectivePendingCount} pending ${effectivePendingCount === 1 ? "approval" : "approvals"}`}>
                    {effectivePendingCount}
                </span>
            )}
        </Badge>
    );
}
