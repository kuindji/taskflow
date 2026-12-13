// Adapted from t3code (MIT, https://github.com/pingdotgg/t3code, 33ee8713): apps/web/src/components/chat/CommandOutputPanel.tsx
import { useLayoutEffect, useRef } from "react";
import { cn } from "../utils/cn";

const FOLLOW_SLACK_PX = 8;

export interface CommandOutputPanelProps {
    output: string;
    running?: boolean;
    truncated?: boolean;
    loadingDetail?: boolean;
    error?: string;
    onLoadFullOutput?: () => void;
    className?: string;
}

export function CommandOutputPanel({
    output,
    running = false,
    truncated = false,
    loadingDetail = false,
    error,
    onLoadFullOutput,
    className,
}: CommandOutputPanelProps) {
    const scrollRef = useRef<HTMLDivElement>(null);
    const followRef = useRef(true);

    useLayoutEffect(() => {
        const element = scrollRef.current;
        if (element && followRef.current) {
            element.scrollTop = element.scrollHeight;
        }
    }, [output, running]);

    if (output.length === 0 && !truncated) {
        if (error) {
            return (
                <div className="text-destructive px-2.5 py-1.5 text-xs">
                    Couldn&apos;t load output: {error}
                </div>
            );
        }
        return running ? (
            <div className="text-muted-foreground px-2.5 py-1.5 text-xs italic">Running…</div>
        ) : (
            <div className="text-muted-foreground px-2.5 py-1.5 text-xs italic">No output.</div>
        );
    }

    return (
        <div
            className={cn(
                "border-border/60 bg-card/80 overflow-hidden rounded-md border",
                className,
            )}>
            {output.length > 0 ? (
                <div
                    ref={scrollRef}
                    onScroll={(event) => {
                        const element = event.currentTarget;
                        followRef.current =
                            element.scrollHeight - element.scrollTop - element.clientHeight <=
                            FOLLOW_SLACK_PX;
                    }}
                    className="text-foreground/85 max-h-80 overflow-auto px-2.5 py-2 font-mono text-xs leading-relaxed">
                    <pre className="m-0 break-words whitespace-pre-wrap">{output}</pre>
                </div>
            ) : null}
            {truncated ? (
                <div
                    className={cn(
                        "bg-secondary/30 flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs",
                        output.length > 0 && "border-border/60 border-t",
                    )}>
                    <span className="text-muted-foreground italic">
                        {running
                            ? "Output truncated (full output available once finished)"
                            : "Output truncated"}
                    </span>
                    {!running && onLoadFullOutput ? (
                        <button
                            type="button"
                            disabled={loadingDetail}
                            onClick={onLoadFullOutput}
                            className="text-accent hover:text-accent/80 font-medium disabled:opacity-50">
                            {loadingDetail ? "Loading…" : "Load full output"}
                        </button>
                    ) : null}
                </div>
            ) : null}
        </div>
    );
}
