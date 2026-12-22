import { useCallback, useEffect } from "react";
import { usageAccountsKey } from "@taskflow/shared";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { onBackendReady } from "@/lib/backend-ready";
import { useWsStatus } from "@/providers/ws-context";
import { useBackendStore } from "@/stores/backend-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useUsageLimitsStore } from "@/stores/usage-limits-store";
import { WeeklyLimitsCard } from "./WeeklyLimitsCard";

const UNREACHABLE = "Can't reach this machine.";

/** Mounted only while the popover is open, so nothing is read before that. */
function PrimaryLimits() {
    const primaryId = useBackendStore((s) => s.primaryId);
    const { connected } = useWsStatus();
    const accountsKey = useSettingsStore((s) =>
        usageAccountsKey((primaryId && s.byBackend[primaryId]) || null),
    );
    const limits = useUsageLimitsStore();
    const { fetchUsageLimits } = limits;

    const refresh = useCallback(() => {
        if (primaryId) void fetchUsageLimits(primaryId);
    }, [primaryId, fetchUsageLimits]);

    useEffect(() => {
        refresh();
        return onBackendReady((readyId) => {
            if (readyId === primaryId) refresh();
        });
        // The store drops the row of an account that moves to another folder.
    }, [primaryId, accountsKey, refresh]);

    // Until the fetch above starts, the store still holds the previous machine's rows.
    const own = limits.backendId === primaryId;
    const accounts = own ? limits.accounts : null;
    const loading = own && limits.loading;
    const unreachable = !connected || (own && limits.error !== null);

    let placeholder = "Install and sign in to Claude, Codex or Antigravity to see limits.";
    if (!accounts && loading) placeholder = "Reading limits…";
    else if (unreachable) placeholder = UNREACHABLE;
    else if (!accounts) placeholder = "Reading limits…";

    return (
        <WeeklyLimitsCard
            accounts={accounts ?? []}
            loading={loading}
            notice={unreachable && accounts?.length ? UNREACHABLE : null}
            placeholder={placeholder}
            onRefresh={refresh}
        />
    );
}

function LimitsButton() {
    return (
        <Popover>
            <PopoverTrigger asChild>
                <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label="Limits"
                    tooltip="Limits"
                    tooltipSide="bottom"
                    className="[-webkit-app-region:no-drag]">
                    <PenIcon name="gauge" className="h-3.5 w-3.5" />
                </Button>
            </PopoverTrigger>
            <PopoverContent
                side="top"
                sideOffset={8}
                collisionPadding={8}
                aria-label="Weekly limits"
                className="flex max-h-(--radix-popover-content-available-height) w-80 flex-col overflow-hidden rounded-[10px] p-0">
                <PrimaryLimits />
            </PopoverContent>
        </Popover>
    );
}

export { LimitsButton };
