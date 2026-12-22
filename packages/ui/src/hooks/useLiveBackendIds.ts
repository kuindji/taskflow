import { useMemo } from "react";
import { useBackendStore } from "@/stores/backend-store";

/**
 * The backends whose data is current, in the sidebar's machine order: a dropped socket marks its
 * machine offline and resets nothing. The browser dev renderer creates no machine rows, so primary
 * counts as live while it has none.
 */
function useLiveBackendIds(): string[] {
    const machines = useBackendStore((s) => s.machines);
    const primaryId = useBackendStore((s) => s.primaryId);
    return useMemo(() => {
        const attached = machines.filter((m) => m.state === "attached");
        const ids = [
            ...attached.filter((m) => m.isLocal),
            ...attached.filter((m) => !m.isLocal),
        ].map((m) => m.id);
        if (primaryId && !machines.some((m) => m.id === primaryId)) ids.unshift(primaryId);
        return ids;
    }, [machines, primaryId]);
}

export { useLiveBackendIds };
