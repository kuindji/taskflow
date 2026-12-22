import { useCallback, useEffect } from "react";
import { usageAccountsKey } from "@taskflow/shared";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { onBackendReady } from "@/lib/backend-ready";
import { useWsStatus } from "@/providers/ws-context";
import { useBackendStore } from "@/stores/backend-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useUIStore } from "@/stores/ui-store";
import { useUsageLimitsStore } from "@/stores/usage-limits-store";
import { WeeklyLimitsCard } from "./WeeklyLimitsCard";

const UNREACHABLE = "Can't reach this machine.";

/** Mounted only while the dialog is open, so nothing is read before that. */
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

function LimitsDialog() {
    const open = useUIStore((s) => s.limitsOpen);
    const setLimitsOpen = useUIStore((s) => s.setLimitsOpen);
    return (
        <Dialog open={open} onOpenChange={setLimitsOpen}>
            <DialogContent
                className="bg-dialog-shell flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-hidden rounded-xl p-1.5 sm:max-w-[380px]"
                aria-describedby={undefined}>
                <DialogHeader className="shrink-0 px-2 py-2">
                    <DialogTitle className="text-[15px]">Limits</DialogTitle>
                </DialogHeader>
                <PrimaryLimits />
            </DialogContent>
        </Dialog>
    );
}

export { LimitsDialog };
