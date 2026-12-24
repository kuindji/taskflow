import {
    isUnsupportedRequest,
    MSG,
    type MobilePushRegisterPayload,
    type MobilePushRegisterResponse,
    type PhoneAlertSettings,
    type PushRegistration,
} from "@taskflow/shared";

import type { PushPermission } from "../native/push";

/** What stops alerts from arriving while the app is closed, for the line in Settings. */
export type PushStatus =
    /** Notifications are off and no chat is set to On. */
    | "off"
    /** Not known, or no machine is connected. */
    | "checking"
    | "ready"
    | "denied"
    | "no-key"
    | "old-machine"
    /** iOS gives this device no token. */
    | "unavailable"
    /** The last notification failed. */
    | { error: string };

export interface PushSync {
    /** Connected, reconnected, settings, chats, permission or token changed. Runs again if called while running. */
    sync(): void;
    /** The same object until it changes. */
    getStatus(): PushStatus;
    subscribe(listener: () => void): () => void;
    dispose(): void;
}

/** One ready socket to a machine. */
interface PushConnection {
    isCurrent(): boolean;
    send(payload: MobilePushRegisterPayload): Promise<MobilePushRegisterResponse>;
}

/** iOS can leave a request for the token open, such as without a network. */
export const TOKEN_WAIT_MS = 10_000;

function isSame(a: PushStatus, b: PushStatus): boolean {
    return typeof a === "object" && typeof b === "object" ? a.error === b.error : a === b;
}

/** Keeps the connected machine up to date on where and when this device wants notifications. */
export function createPushSync(deps: {
    permission: () => Promise<PushPermission>;
    askPermission: () => Promise<PushPermission>;
    readRegistration: () => Promise<PushRegistration>;
    onTokenChange: (run: (token: string) => void) => () => void;
    settings: { get(): PhoneAlertSettings; isLoaded(): boolean };
    /** Whether a chat notifies even with "Show notifications" off. */
    anyChatOn: () => boolean;
    isActive: () => boolean;
    connection: () => PushConnection | null;
    schedule: (run: () => void, delayMs: number) => () => void;
}): PushSync {
    let disposed = false;
    let status: PushStatus = "off";
    const listeners = new Set<() => void>();
    let running = false;
    let again = false;
    let asked = false;
    let registration: PushRegistration | null = null;
    let reading: Promise<void> | null = null;
    /** A run went on without the read's result. */
    let readIsLate = false;
    /** The token heard during a read, which can be newer than the one it returns. */
    let heardToken: string | null = null;

    const setStatus = (next: PushStatus) => {
        if (disposed || isSame(status, next)) return;
        status = next;
        for (const listener of listeners) listener();
    };

    const offToken = deps.onTokenChange((token) => {
        if (!registration) {
            heardToken = token;
            return;
        }
        if (registration.token === token) return;
        registration = { ...registration, token };
        sync();
    });

    const isWanted = () => deps.settings.get().enabled || deps.anyChatOn();

    async function permission(): Promise<PushPermission> {
        try {
            const current = await deps.permission();
            if (current !== "undetermined" || asked || !isWanted() || !deps.isActive()) {
                return current;
            }
            asked = true;
            return await deps.askPermission();
        } catch (err) {
            console.warn("[taskflow] couldn't read the notification permission", err);
            return "undetermined";
        }
    }

    async function readToken(): Promise<void> {
        readIsLate = false;
        heardToken = null;
        try {
            const read = await deps.readRegistration();
            registration = { ...read, token: heardToken ?? read.token };
        } catch {
            // The status says it; the next run tries again.
        }
        reading = null;
        if (readIsLate && registration) sync();
    }

    /** Null when iOS gives no token, or not in time. */
    async function currentRegistration(): Promise<PushRegistration | null> {
        if (registration) return registration;
        // Its end starts another run.
        if (reading && readIsLate) return null;
        reading ??= readToken();
        let cancel = () => {};
        const tooLate = new Promise<void>((resolve) => {
            cancel = deps.schedule(() => {
                readIsLate = true;
                resolve();
            }, TOKEN_WAIT_MS);
        });
        await Promise.race([reading, tooLate]);
        cancel();
        return registration;
    }

    async function run(): Promise<void> {
        if (!deps.settings.isLoaded()) return;
        const connection = deps.connection();
        // What an earlier connection answered says nothing about this machine.
        if (!isWanted()) setStatus("off");
        else if (!connection || status === "off") setStatus("checking");

        const isStale = () => disposed || (connection !== null && !connection.isCurrent());
        const allowed = await permission();
        if (isStale()) return;
        const target = allowed === "granted" ? await currentRegistration() : null;
        if (isStale()) return;

        let answer: PushStatus = "checking";
        if (connection) {
            try {
                const { key, lastError } = await connection.send({
                    registration: target,
                    alerts: deps.settings.get(),
                });
                if (key === "missing") answer = "no-key";
                else answer = lastError === null ? "ready" : { error: lastError };
            } catch (err) {
                if (isUnsupportedRequest(err, MSG.MOBILE_PUSH_REGISTER)) answer = "old-machine";
                else console.warn("[taskflow] couldn't register for notifications", err);
            }
            if (isStale()) return;
        }
        if (!isWanted()) setStatus("off");
        else if (allowed === "denied") setStatus("denied");
        else if (allowed === "undetermined") setStatus("checking");
        else setStatus(target ? answer : "unavailable");
    }

    function sync(): void {
        if (disposed) return;
        if (running) {
            again = true;
            return;
        }
        running = true;
        const loop = async () => {
            do {
                again = false;
                await run();
            } while (again && !disposed);
            running = false;
        };
        void loop();
    }

    return {
        sync,
        getStatus: () => status,
        subscribe(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        dispose() {
            disposed = true;
            offToken();
            listeners.clear();
        },
    };
}

/** The line under the switches; null when there is nothing to say. */
export function pushStatusLine(status: PushStatus, machine: string): string | null {
    if (typeof status === "object") return `The last notification wasn't sent. ${status.error}`;
    switch (status) {
        case "off":
        case "checking":
            return null;
        case "ready":
            return "Notifications also arrive while the app is closed.";
        case "no-key":
            return `Only while the app is open. To get them when it's closed, add a push key on ${machine}: Settings → Mobile Access.`;
        case "denied":
            return "Notifications are turned off for Taskflow in iOS Settings.";
        case "old-machine":
            return `Update Taskflow on ${machine} to get notifications while the app is closed.`;
        case "unavailable":
            return "This device can't receive notifications while the app is closed.";
    }
}
