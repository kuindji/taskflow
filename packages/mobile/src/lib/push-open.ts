import type { PushAlertData } from "@taskflow/shared";

import type { ConnectionState } from "./connection-controller";
import { machineOfPush, type SavedMachine } from "./machines";

/** How long a tap waits for its machine and its chat. */
export const OPEN_WITHIN_MS = 30_000;

const NOT_PAIRED = "That machine is no longer paired with this device.";
export const SESSION_GONE = "That session is no longer in the sidebar.";

export interface AlertTarget {
    sessionId: string;
    /** The request card to scroll to, while it's pending. */
    requestId: string | null;
}

/** `busy`: a sheet with a submission keeps the screen. `missing`: the chat isn't in the lists. */
export type OpenAlertResult = "opened" | "busy" | "missing" | "not-ready";

export interface PushOpen {
    tapped(data: PushAlertData): void;
    /** The machines, connection, lists or screens changed: a waiting tap looks again. */
    advance(): void;
    dispose(): void;
}

interface Tap {
    data: PushAlertData;
    sessionId: string;
    cancelTimeout: () => void;
    switching: boolean;
    /** Its machine was the app's machine, so another one now is the owner's choice. */
    arrived: boolean;
    /** The count of list loads when the chat was missing from them. */
    missingAt: number | null;
}

/** Opens the chat of a tapped notification, once its machine is connected and its data is there. */
export function createPushOpen(deps: {
    machines: () => readonly SavedMachine[];
    connection: () => ConnectionState;
    /** Whether the machine's first load finished, and how many brought its projects and tasks. */
    lists: () => { loaded: boolean; loads: number };
    /** The screens of this connection are up: a machine switch replaces them. */
    isNavigationReady: () => boolean;
    isSheetBusy: () => boolean;
    switchTo: (machineId: string) => Promise<void>;
    reload: () => void;
    openAlert: (target: AlertTarget) => OpenAlertResult;
    say: (message: string) => void;
    schedule: (run: () => void, delayMs: number) => () => void;
}): PushOpen {
    let waiting: Tap | null = null;

    const forget = () => {
        waiting?.cancelTimeout();
        waiting = null;
    };
    const end = (message: string) => {
        forget();
        deps.say(message);
    };
    const shownMachineId = () => {
        const state = deps.connection();
        return "machine" in state ? state.machine.id : null;
    };

    function switchMachine(tap: Tap, machineId: string): void {
        // A switch replaces every screen, and the sheet's submission with them.
        if (deps.isSheetBusy()) {
            forget();
            return;
        }
        tap.switching = true;
        const settled = () => {
            // The owner chose another machine meanwhile.
            if (waiting === tap && shownMachineId() !== machineId) forget();
        };
        deps.switchTo(machineId).then(settled, settled);
    }

    function advance(): void {
        const tap = waiting;
        if (!tap) return;
        const state = deps.connection();
        if (state.kind === "starting") return;
        const machine = machineOfPush(deps.machines(), tap.data);
        if (!machine) {
            end(NOT_PAIRED);
            return;
        }
        if (shownMachineId() !== machine.id) {
            if (tap.arrived) forget();
            else if (!tap.switching) switchMachine(tap, machine.id);
            return;
        }
        tap.arrived = true;

        const { loaded, loads } = deps.lists();
        if (state.kind !== "connected" || !loaded || !deps.isNavigationReady()) return;
        const { sessionId, data } = tap;
        const result = deps.openAlert({ sessionId, requestId: data.requestId ?? null });
        if (result === "not-ready") return;
        if (result !== "missing") {
            forget();
        } else if (tap.missingAt === null) {
            // After a reconnect the lists can be older than the chat.
            tap.missingAt = loads;
            deps.reload();
        } else if (tap.missingAt !== loads) {
            end(SESSION_GONE);
        }
    }

    return {
        advance,
        tapped(data) {
            forget();
            const { sessionId } = data;
            // A test: the tap already opened the app.
            if (sessionId === undefined) return;
            waiting = {
                data,
                sessionId,
                cancelTimeout: deps.schedule(forget, OPEN_WITHIN_MS),
                switching: false,
                arrived: false,
                missingAt: null,
            };
            advance();
        },
        dispose: forget,
    };
}
