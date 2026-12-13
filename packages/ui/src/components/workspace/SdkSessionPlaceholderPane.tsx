import { isAgentType } from "@taskflow/shared";
import type { SessionStatus } from "@taskflow/shared";
import type { Tab } from "@/stores/session-store";
import { useSessionStore } from "@/stores/session-store";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { StatusDot } from "@/components/ui/status-dot";
import { cn } from "@/lib/utils";
import { AGENT_META } from "./tab-constants";

interface SdkSessionPlaceholderPaneProps {
    tab: Tab;
    onClose: () => void;
}

function formatStatusLabel(status?: SessionStatus, sessionState?: Tab["sessionState"]): string {
    if (sessionState === "resuming") return "Resuming";
    if (sessionState === "interrupted") return "Interrupted";
    if (status === "working") return "Working";
    if (status === "attention") return "Needs attention";
    if (status === "initializing") return "Initializing";
    return "Idle";
}

function SdkSessionPlaceholderPane({ tab, onClose }: SdkSessionPlaceholderPaneProps) {
    const status = useSessionStore((s) =>
        tab.sessionId ? s.sessionStatus[tab.sessionId] : undefined,
    );
    const pendingCount = useSessionStore((s) =>
        tab.sessionId ? (s.pendingRequestsBySession[tab.sessionId]?.count ?? 0) : 0,
    );
    const meta = isAgentType(tab.type) ? AGENT_META[tab.type] : null;
    const AgentIcon = meta?.icon ?? null;
    const statusLabel = formatStatusLabel(status, tab.sessionState);

    return (
        <div className="bg-background flex flex-1 items-center justify-center p-6">
            <div className="border-border bg-card flex w-full max-w-md flex-col items-center gap-4 rounded-xl border p-6 text-center shadow-sm">
                <div className="flex flex-col items-center gap-2">
                    {AgentIcon && (
                        <div className="bg-muted flex size-12 items-center justify-center rounded-xl">
                            <AgentIcon className={cn("size-7", meta?.colorClass)} />
                        </div>
                    )}
                    <div className="flex flex-wrap items-center justify-center gap-2">
                        <h2 className="text-foreground text-base font-semibold">{tab.label}</h2>
                        <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
                            SDK
                        </Badge>
                    </div>
                </div>

                <div className="flex flex-wrap items-center justify-center gap-2 text-xs">
                    <span className="text-muted-foreground inline-flex items-center gap-1.5">
                        <StatusDot status={status} />
                        <span>{statusLabel}</span>
                    </span>
                    {pendingCount > 0 && (
                        <Badge
                            variant="outline"
                            className="border-warning/40 bg-warning/15 text-warning px-2 py-0.5 text-xs">
                            {pendingCount} pending {pendingCount === 1 ? "approval" : "approvals"}
                        </Badge>
                    )}
                </div>

                {tab.cwd && (
                    <div
                        className="bg-muted/60 text-muted-foreground w-full truncate rounded-md px-3 py-1.5 font-mono text-xs"
                        title={tab.cwd}>
                        {tab.cwd}
                    </div>
                )}

                <p className="text-muted-foreground text-sm leading-relaxed">
                    Started for Mobile Companion. Open Taskflow on your phone to interact with this
                    session.
                </p>

                <Button variant="destructive" onClick={onClose} className="mt-1">
                    Close Session
                </Button>
            </div>
        </div>
    );
}

export { SdkSessionPlaceholderPane };
export type { SdkSessionPlaceholderPaneProps };
