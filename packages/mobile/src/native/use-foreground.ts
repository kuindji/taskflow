import { useSyncExternalStore } from "react";
import { AppState } from "react-native";

function subscribe(listener: () => void): () => void {
    const sub = AppState.addEventListener("change", listener);
    return () => sub.remove();
}

const isForeground = () => AppState.currentState === "active";

/** Whether the app is in front and active. */
export function useForeground(): boolean {
    return useSyncExternalStore(subscribe, isForeground);
}
