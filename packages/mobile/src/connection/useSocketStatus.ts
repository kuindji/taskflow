import type { MobileConnectionStatus } from "@taskflow/mobile-core";
import { useEffect, useState } from "react";

import { useConnection } from "./useConnection";

/** The live socket's status, or null while there is no connected client. */
export function useSocketStatus(): MobileConnectionStatus | null {
    const { state } = useConnection();
    const client = state.kind === "connected" ? state.client : null;
    const [status, setStatus] = useState<MobileConnectionStatus | null>(null);
    useEffect(() => {
        if (!client) {
            setStatus(null);
            return undefined;
        }
        setStatus(client.getStatus());
        return client.onStatusChange(setStatus);
    }, [client]);
    return status;
}
