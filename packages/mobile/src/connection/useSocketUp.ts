import { isSocketUp } from "../lib/usage-limits-load";
import { useConnection } from "./useConnection";
import { useSocketStatus } from "./useSocketStatus";

/** Whether the connection can carry requests: see `isSocketUp`. */
export function useSocketUp(): boolean {
    const { state } = useConnection();
    return isSocketUp(state.kind, useSocketStatus());
}
