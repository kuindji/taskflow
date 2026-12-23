import { createContext, useContext } from "react";

import type { PushStatus } from "../lib/push-sync";

interface PushContextValue {
    status: PushStatus;
    /** Registers with the machine again, and so learns whether it has a push key by now. */
    sync: () => void;
}

export const PushContext = createContext<PushContextValue | null>(null);

export function usePush(): PushContextValue {
    const value = useContext(PushContext);
    if (!value) throw new Error("usePush() needs a PushProvider");
    return value;
}
