// Adapted from t3code (MIT, https://github.com/pingdotgg/t3code, 33ee8713): apps/web/src/components/chat/DiffStatLabel.tsx
import { memo } from "react";
import { cn } from "../utils/cn";

const compactDecimalFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });

function formatCompactDiffCount(value: number): string {
    if (value < 1000) return String(value);
    if (value < 999_500) {
        const k = value / 1000;
        return `${k < 10 ? compactDecimalFormat.format(Math.round(value / 100) / 10) : Math.round(k)}k`;
    }
    if (value < 999_500_000) {
        const m = value / 1_000_000;
        return `${m < 10 ? compactDecimalFormat.format(Math.round(value / 100_000) / 10) : Math.round(m)}m`;
    }
    const b = value / 1_000_000_000;
    return `${b < 10 ? compactDecimalFormat.format(Math.round(value / 100_000_000) / 10) : Math.round(b)}b`;
}

export interface DiffStatLabelProps {
    additions: number;
    deletions: number;
    className?: string;
    layout?: "aligned" | "inline";
}

export const DiffStatLabel = memo(function DiffStatLabel({
    additions,
    deletions,
    className,
    layout = "aligned",
}: DiffStatLabelProps) {
    return (
        <span
            role="group"
            aria-label={`${additions} additions, ${deletions} deletions`}
            className={cn(
                layout === "inline"
                    ? "inline-flex items-center gap-1 align-middle tabular-nums"
                    : "inline-grid grid-cols-[4ch_4ch] gap-2 text-right align-middle tabular-nums",
                className,
            )}>
            <span aria-hidden="true" className="text-success font-mono">
                +{formatCompactDiffCount(additions)}
            </span>
            <span aria-hidden="true" className="text-destructive font-mono">
                -{formatCompactDiffCount(deletions)}
            </span>
        </span>
    );
});
