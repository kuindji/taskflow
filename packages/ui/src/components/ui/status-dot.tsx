import type { DisplaySessionStatus } from "@taskflow/shared";
import { cn } from "@/lib/utils";

interface StatusDotProps {
    status?: DisplaySessionStatus;
    className?: string;
}

export function StatusDot({ status, className }: StatusDotProps) {
    if (!status) return null;

    return (
        <span
            className={cn(
                "inline-block h-2 w-2 shrink-0 rounded-full",
                status === "input" && "bg-info",
                status === "working" && "bg-success",
                status === "attention" && "bg-warning animate-pulse",
                status === "initializing" && "bg-muted-foreground animate-pulse",
                className,
            )}
        />
    );
}

/** Something is there, but it has no status to show. */
export function IdleDot() {
    return <span className="bg-muted-foreground/30 inline-block h-2 w-2 shrink-0 rounded-full" />;
}
