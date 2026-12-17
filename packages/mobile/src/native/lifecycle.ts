import type { LifecycleSignal, LifecycleSource } from "@taskflow/mobile-core";
import * as Network from "expo-network";
import { AppState } from "react-native";
import { createLifecycleTracker } from "../lib/lifecycle-tracker";

/**
 * `AppState` changes become foreground and background signals; a change of network type or
 * of internet reachability becomes `network-changed`.
 */
export function createAppLifecycleSource(): LifecycleSource {
    return {
        subscribe(listener: (signal: LifecycleSignal) => void) {
            const tracker = createLifecycleTracker(() => Date.now());
            const appState = AppState.addEventListener("change", (state) => {
                const signal = tracker.onAppState(state);
                if (signal) listener(signal);
            });
            let last: { type?: string; reachable?: boolean | null } | null = null;
            // Seed the baseline, so the first real change counts; an event that beats it wins.
            void Network.getNetworkStateAsync().then(
                (state) => {
                    last ??= { type: state.type, reachable: state.isInternetReachable };
                },
                () => {},
            );
            const network = Network.addNetworkStateListener((event) => {
                const next = { type: event.type, reachable: event.isInternetReachable };
                const changed =
                    last !== null && (last.type !== next.type || last.reachable !== next.reachable);
                last = next;
                if (changed) listener("network-changed");
            });
            return () => {
                appState.remove();
                network.remove();
            };
        },
    };
}
