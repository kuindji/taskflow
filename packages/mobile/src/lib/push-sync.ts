import {
    isUnsupportedRequest,
    MSG,
    type MobilePushRegisterPayload,
    type MobilePushRegisterResponse,
    type PhoneAlertSettings,
    type PushRegistration,
} from "@taskflow/shared";
import { RELAY_MESSAGES, type PushAddress } from "@taskflow/shared/push-relay";

import type { PushPermission } from "../native/push";
import { RelayUnsupportedError, type RelayEntry } from "./relay-access";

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
    /** No ticket from the relay; the next try is planned. */
    | "relay-failed"
    /** This device can't prove to the relay that it runs the real app. */
    | "relay-unsupported"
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

/** The push relay for one pairing. */
export interface PushConnectionRelay {
    /** The pairing's public ID. */
    device: string;
    /** What the computer should have; a new one comes before the one it confirmed. */
    current(address: PushAddress): Promise<RelayEntry | null>;
    /** Asks the relay and makes the new key. Stores nothing. */
    request(address: PushAddress): Promise<RelayEntry>;
    add(entry: RelayEntry): Promise<void>;
    confirm(entry: RelayEntry): Promise<void>;
    drop(entry: RelayEntry): Promise<void>;
}

/** One ready socket to a machine. */
export interface PushConnection {
    isCurrent(): boolean;
    send(payload: MobilePushRegisterPayload): Promise<MobilePushRegisterResponse>;
    /** Null when this app was built without a relay. */
    relay: PushConnectionRelay | null;
}

/** iOS can leave a request for the token open, such as without a network. */
export const TOKEN_WAIT_MS = 10_000;

/** Between tries to get a ticket: doubled each time, up to the longest. */
export const RELAY_RETRY_MS = 60_000;
export const RELAY_RETRY_MAX_MS = 60 * 60_000;

interface RelayRetry {
    failures: number;
    /** Null once the wait is over. */
    cancel: (() => void) | null;
}

function isSame(a: PushStatus, b: PushStatus): boolean {
    return typeof a === "object" && typeof b === "object" ? a.error === b.error : a === b;
}

function withRelay(address: PushAddress | null, entry: RelayEntry | null): PushRegistration | null {
    if (!address || !entry) return address;
    const { url, ticket, keyId, secret } = entry;
    return { ...address, relay: { url, ticket, key: { id: keyId, secret } } };
}

/** What a computer with a way to this phone says about the last notification. */
function lastResult(lastError: string | null): PushStatus {
    // It keeps this until a notification gets through, also after it got a new ticket.
    return lastError === null || lastError === RELAY_MESSAGES.badTicket
        ? "ready"
        : { error: lastError };
}

/** Keeps the connected machine up to date on where and when this device wants notifications. */
export function createPushSync(deps: {
    permission: () => Promise<PushPermission>;
    askPermission: () => Promise<PushPermission>;
    readRegistration: () => Promise<PushAddress>;
    onTokenChange: (run: (token: string) => void) => () => void;
    settings: { get(): PhoneAlertSettings; isLoaded(): boolean };
    /** Whether a chat notifies even with "Show notifications" off. */
    anyChatOn: () => boolean;
    isActive: () => boolean;
    connection: () => PushConnection | null;
    now: () => number;
    schedule: (run: () => void, delayMs: number) => () => void;
}): PushSync {
    let disposed = false;
    let status: PushStatus = "off";
    const listeners = new Set<() => void>();
    let running = false;
    let again = false;
    let asked = false;
    let registration: PushAddress | null = null;
    let reading: Promise<void> | null = null;
    /** A run went on without the read's result. */
    let readIsLate = false;
    /** The token heard during a read, which can be newer than the one it returns. */
    let heardToken: string | null = null;
    /** By pairing, so one computer's trouble doesn't hold up another. */
    const relayRetries = new Map<string, RelayRetry>();
    /** Until the app restarts. */
    let isRelayUnsupported = false;
    /** Key IDs of refused tickets, in case one can't be deleted. */
    const refused = new Set<string>();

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
    async function currentRegistration(): Promise<PushAddress | null> {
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

    /** A wait that already runs stays as it is. */
    function retryRelayLater(device: string): void {
        const earlier = relayRetries.get(device);
        if (disposed || earlier?.cancel) return;
        const failures = earlier?.failures ?? 0;
        const retry: RelayRetry = { failures: failures + 1, cancel: null };
        retry.cancel = deps.schedule(
            () => {
                retry.cancel = null;
                sync();
            },
            Math.min(RELAY_RETRY_MS * 2 ** failures, RELAY_RETRY_MAX_MS),
        );
        relayRetries.set(device, retry);
    }

    function stopRelayRetry(device: string): void {
        relayRetries.get(device)?.cancel?.();
        relayRetries.delete(device);
    }

    /** A new ticket and key, stored before the computer hears of them. */
    async function renewRelay(
        relay: PushConnectionRelay,
        address: PushAddress,
        isOver: () => boolean,
    ): Promise<RelayEntry | "over" | "relay-failed" | "relay-unsupported"> {
        if (isRelayUnsupported) return "relay-unsupported";
        if (relayRetries.get(relay.device)?.cancel) return "relay-failed";
        try {
            const entry = await relay.request(address);
            // The pairing may have been forgotten meanwhile, and its keys with it.
            if (isOver()) return "over";
            await relay.add(entry);
            return isOver() ? "over" : entry;
        } catch (err) {
            if (err instanceof RelayUnsupportedError) {
                isRelayUnsupported = true;
                return isOver() ? "over" : "relay-unsupported";
            }
            console.warn("[taskflow] couldn't get a ticket from the relay", err);
            retryRelayLater(relay.device);
            return isOver() ? "over" : "relay-failed";
        }
    }

    /** Registers, and gets a ticket when the computer needs one. Null when the connection is over. */
    async function register(
        connection: PushConnection,
        address: PushAddress | null,
    ): Promise<PushStatus | null> {
        const { relay } = connection;
        const isOver = () => disposed || !connection.isCurrent();
        const isSaved = (change: Promise<void>) =>
            change.then(
                () => true,
                (err: unknown) => {
                    console.warn("[taskflow] couldn't save the relay's ticket", err);
                    return false;
                },
            );

        let entry: RelayEntry | null = null;
        let isUnreadable = false;
        if (address && relay) {
            try {
                entry = await relay.current(address);
                if (entry && refused.has(entry.keyId)) {
                    await isSaved(relay.drop(entry));
                    entry = null;
                }
            } catch (err) {
                // It still registers: a computer with its own push key needs nothing else.
                console.warn("[taskflow] couldn't read the relay's ticket", err);
                isUnreadable = true;
            }
            if (isOver()) return null;
        }

        /** What holds while an old ticket still works, however its renewal ends. */
        let working: PushStatus | null = null;
        for (let renewed = false; ; renewed = true) {
            let answer: MobilePushRegisterResponse;
            try {
                answer = await connection.send({
                    registration: withRelay(address, entry),
                    alerts: deps.settings.get(),
                });
            } catch (err) {
                if (isOver()) return null;
                if (isUnsupportedRequest(err, MSG.MOBILE_PUSH_REGISTER)) return "old-machine";
                console.warn("[taskflow] couldn't register for notifications", err);
                // A ticket the computer hasn't confirmed is kept, and sent again.
                if (relay && (renewed || entry?.pending)) retryRelayLater(relay.device);
                return working ?? "checking";
            }
            if (isOver()) return null;

            const { key, lastError, route } = answer;
            if (!relay || !route) {
                if (key === "set") return lastResult(lastError);
                return relay ? "old-machine" : "no-key";
            }
            if (route === "own-key") return lastResult(lastError);
            if (route === "relay") {
                working = lastResult(lastError);
                if (!entry) return working;
                const isConfirmed = await isSaved(relay.confirm(entry));
                if (isOver()) return null;
                if (!isConfirmed) {
                    // A new ticket would take the place of this one, which the computer uses.
                    retryRelayLater(relay.device);
                    return working;
                }
                if (entry.renewAt > deps.now()) {
                    stopRelayRetry(relay.device);
                    return working;
                }
            } else {
                working = null;
                if (entry) {
                    refused.add(entry.keyId);
                    await isSaved(relay.drop(entry));
                }
                if (isOver()) return null;
            }

            // `run` says what stands in the way.
            if (!address || !isWanted()) return working ?? "checking";
            if (renewed || isUnreadable) {
                retryRelayLater(relay.device);
                return working ?? "relay-failed";
            }
            const next = await renewRelay(relay, address, isOver);
            if (next === "over") return null;
            if (typeof next === "string") return working ?? next;
            entry = next;
        }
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
            const registered = await register(connection, target);
            if (registered === null) return;
            answer = registered;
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
            for (const { cancel } of relayRetries.values()) cancel?.();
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
        case "relay-failed":
            return "Couldn't set up notifications for when the app is closed. Taskflow will try again.";
        case "relay-unsupported":
            return "This device can't confirm that it runs the real app, so notifications only arrive while the app is open.";
    }
}
