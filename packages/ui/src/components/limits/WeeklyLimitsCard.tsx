import { useEffect, useState } from "react";
import {
    usageAsOfLabel,
    usageBand,
    usageErrorLine,
    usageMeter,
    usagePercentLabel,
    usageResetsLabel,
} from "@taskflow/shared";
import type {
    UsageBand,
    UsageDayMarker,
    UsageLimitAccount,
    UsageLimitAgentType,
    UsageLimitWeekly,
} from "@taskflow/shared";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import type { PenIconName } from "@/components/pen-icons/types";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const MINUTE_MS = 60_000;

const AGENT_ICONS: Record<UsageLimitAgentType, PenIconName> = {
    claude: "agent-claude",
    codex: "agent-codex",
    antigravity: "agent-antigravity",
};

const BAND_FILL: Record<UsageBand, string> = {
    normal: "bg-accent",
    warning: "bg-warning",
    critical: "bg-destructive",
};

const BAND_TEXT: Record<UsageBand, string> = {
    normal: "text-ansi-accent",
    warning: "text-ansi-yellow",
    critical: "text-ansi-red",
};

const MARK_COLOR: Record<UsageDayMarker["phase"], string> = {
    past: "bg-muted-foreground",
    current: "bg-foreground",
    future: "bg-secondary-foreground",
};

/** Moves the pace and drops it at the reset without a fetch. */
function useMinuteClock(): Date {
    const [now, setNow] = useState(() => new Date());
    useEffect(() => {
        const timer = setInterval(() => setNow(new Date()), MINUTE_MS);
        return () => clearInterval(timer);
    }, []);
    return now;
}

const share = (fraction: number) => `${fraction * 100}%`;

function LimitBar({ weekly, now }: { weekly: UsageLimitWeekly | null; now: Date }) {
    const { fill, ghost, overBudgetFrom, markers } = usageMeter(weekly, now);
    const layer = "absolute inset-y-0";
    return (
        <div aria-hidden className="bg-muted relative h-1 overflow-hidden rounded-full">
            {ghost !== null && (
                <div
                    data-limit-bar="ghost"
                    className={cn(layer, "bg-accent/35 left-0 rounded-full")}
                    style={{ width: share(ghost) }}
                />
            )}
            <div
                data-limit-bar="fill"
                className={cn(
                    layer,
                    "left-0 rounded-full",
                    BAND_FILL[usageBand(weekly?.usedPercent ?? 0)],
                )}
                style={{ width: share(fill) }}
            />
            {overBudgetFrom !== null && (
                <div
                    data-limit-bar="over"
                    className={cn(layer, "bg-destructive rounded-r-full")}
                    style={{ left: share(overBudgetFrom), width: share(fill - overBudgetFrom) }}
                />
            )}
            {markers.map(({ fraction, phase }) => (
                <div
                    key={fraction}
                    data-limit-mark={phase}
                    className={cn(layer, "w-[1.5px] -translate-x-1/2", MARK_COLOR[phase])}
                    style={{ left: share(fraction) }}
                />
            ))}
        </div>
    );
}

/** The left of the second line. An account that was never read has nothing to say there. */
function limitStatus({ weekly, readAt, error }: UsageLimitAccount): string | null {
    if (weekly) return weekly.resetsAt && usageResetsLabel(weekly.resetsAt);
    if (error?.kind === "signed-out") return "Not signed in";
    return readAt && "No weekly limit";
}

function LimitRow({ account, now }: { account: UsageLimitAccount; now: Date }) {
    const { agent, label, plan, weekly, readAt } = account;
    const status = limitStatus(account);
    return (
        <li className="space-y-1.5 px-3 py-2">
            <div className="flex items-center gap-1.5 text-[13px]">
                <PenIcon
                    name={AGENT_ICONS[agent]}
                    className="text-secondary-foreground size-3.5 shrink-0"
                />
                <span className="text-foreground truncate font-medium">{label}</span>
                {plan && <span className="text-ansi-comment shrink-0 text-xs">{plan}</span>}
                <span
                    data-limit-percent=""
                    className={cn(
                        "ml-auto shrink-0 pl-2 font-semibold tabular-nums",
                        weekly ? BAND_TEXT[usageBand(weekly.usedPercent)] : "text-ansi-comment",
                    )}>
                    {usagePercentLabel(weekly?.usedPercent ?? null)}
                </span>
            </div>
            <LimitBar weekly={weekly} now={now} />
            {(status || readAt) && (
                <div className="text-ansi-comment flex justify-between gap-2 text-[11px] tabular-nums">
                    <span>{status}</span>
                    {readAt && <span>{usageAsOfLabel(readAt)}</span>}
                </div>
            )}
        </li>
    );
}

interface WeeklyLimitsCardProps {
    accounts: readonly UsageLimitAccount[];
    loading: boolean;
    /** A line above the rows, for a problem that isn't one account's. */
    notice: string | null;
    /** Shown instead of rows while there are none. */
    placeholder: string;
    onRefresh: () => void;
}

function WeeklyLimitsCard({
    accounts,
    loading,
    notice,
    placeholder,
    onRefresh,
}: WeeklyLimitsCardProps) {
    const now = useMinuteClock();
    const errors = usageErrorLine(accounts);
    return (
        <section className="bg-card flex min-h-0 flex-col rounded-[10px]">
            <div className="flex h-9 shrink-0 items-center justify-between px-3">
                <h3 className="text-secondary-foreground text-xs font-medium">Weekly limits</h3>
                <Button
                    variant="ghost"
                    size="icon-xs"
                    onClick={onRefresh}
                    disabled={loading}
                    aria-label="Refresh limits"
                    title="Refresh limits"
                    className="bg-muted size-5 rounded-full">
                    <PenIcon
                        name={loading ? "spinner" : "restart"}
                        className={cn("size-3", loading && "animate-spin")}
                    />
                </Button>
            </div>
            {(notice || errors) && (
                <div className="text-ansi-red max-h-24 shrink-0 space-y-1 overflow-y-auto px-3 pb-2 text-xs">
                    {notice && <p>{notice}</p>}
                    {errors && <p data-limit-errors="">{errors}</p>}
                </div>
            )}
            {accounts.length > 0 ? (
                <ul className="border-border divide-border min-h-0 divide-y overflow-y-auto border-t">
                    {accounts.map((account) => (
                        <LimitRow key={account.id} account={account} now={now} />
                    ))}
                </ul>
            ) : (
                <p className="border-border text-ansi-comment border-t px-3 py-4 text-xs">
                    {placeholder}
                </p>
            )}
        </section>
    );
}

export { WeeklyLimitsCard };
