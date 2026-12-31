/** How this device lets its computers reach it through the push relay. */

import type { FetchInitLike, FetchLike } from "@taskflow/mobile-core";
import {
    attestedText,
    RELAY_PATHS,
    type PushAddress,
    type RelayTicketRequest,
    type RelayTicketResponse,
} from "@taskflow/shared/push-relay";

/** The notification extension reads it too: `targets/notification-service/PushEnvelope.swift`. */
export const PUSH_KEYS_STORAGE_KEY = "taskflow.push-keys.v1";

/** A ticket and the message key that goes with it. */
export interface RelayEntry {
    /** The pairing's public ID. */
    device: string;
    /** The relay's address. */
    url: string;
    /** The device token inside the ticket. */
    token: string;
    ticket: string;
    renewAt: number;
    keyId: string;
    secret: string;
    /** The computer hasn't confirmed it yet. */
    pending?: true;
    /** Set once replaced. */
    expiresAt?: number;
}

export interface RelayStore {
    /** The pending entry if there is one, else the confirmed one. Never a replaced one. */
    current(device: string, token: string, url: string): Promise<RelayEntry | null>;
    /** Saved as pending before the computer hears of it, in place of an earlier pending one. */
    add(entry: RelayEntry): Promise<void>;
    /**
     * The computer has this one: older entries of the device end in an hour. An end already set
     * stays, and nothing is written when nothing changes.
     */
    confirm(entry: RelayEntry): Promise<void>;
    /** The computer refused this one. */
    drop(entry: RelayEntry): Promise<void>;
    /** The pairing is over. */
    forget(device: string): Promise<void>;
    /** Drops the entries of every other pairing, and expired ones. */
    keepOnly(devices: readonly string[]): Promise<void>;
}

/** A notification sent just before the change can arrive that late. */
const REPLACED_FOR_MS = 60 * 60_000;

function isRelayEntry(value: unknown): value is RelayEntry {
    if (typeof value !== "object" || value === null) return false;
    const r = value as Record<string, unknown>;
    return (
        typeof r.device === "string" &&
        typeof r.url === "string" &&
        typeof r.token === "string" &&
        typeof r.ticket === "string" &&
        typeof r.renewAt === "number" &&
        typeof r.keyId === "string" &&
        typeof r.secret === "string" &&
        (r.pending === undefined || r.pending === true) &&
        (r.expiresAt === undefined || typeof r.expiresAt === "number")
    );
}

function parseEntries(raw: string | null): RelayEntry[] {
    if (!raw) return [];
    try {
        const data: unknown = JSON.parse(raw);
        return Array.isArray(data) ? data.filter(isRelayEntry) : [];
    } catch {
        return [];
    }
}

export function createRelayStore(deps: {
    /** Rejects when it can't be read; then nothing is written either. */
    read(): Promise<string | null>;
    write(raw: string): Promise<void>;
    now(): number;
}): RelayStore {
    let queue: Promise<unknown> = Promise.resolve();

    /** One after another, in call order. */
    function enqueue<T>(run: () => Promise<T>): Promise<T> {
        const result = queue.then(run);
        queue = result.catch(() => {});
        return result;
    }

    /** `edit` returns the same array when nothing changes. */
    function change(edit: (entries: RelayEntry[]) => RelayEntry[]): Promise<void> {
        return enqueue(async () => {
            const entries = parseEntries(await deps.read());
            const next = edit(entries);
            if (next !== entries) await deps.write(JSON.stringify(next));
        });
    }

    function keep(isKept: (entry: RelayEntry) => boolean): Promise<void> {
        return change((entries) => (entries.every(isKept) ? entries : entries.filter(isKept)));
    }

    return {
        current: (device, token, url) =>
            enqueue(async () => {
                const entries = parseEntries(await deps.read()).filter(
                    (entry) =>
                        entry.device === device &&
                        entry.token === token &&
                        entry.url === url &&
                        entry.expiresAt === undefined,
                );
                return entries.find(({ pending }) => pending) ?? entries.at(-1) ?? null;
            }),
        add: (entry) =>
            change((entries) => [
                ...entries.filter(({ device, pending }) => device !== entry.device || !pending),
                { ...entry, pending: true },
            ]),
        confirm: ({ device, keyId }) =>
            change((entries) => {
                const isThis = (entry: RelayEntry) =>
                    entry.device === device && entry.keyId === keyId;
                const isOlder = (entry: RelayEntry) =>
                    entry.device === device && !isThis(entry) && entry.expiresAt === undefined;
                const confirmed = entries.find(isThis);
                if (!confirmed || (!confirmed.pending && !entries.some(isOlder))) return entries;
                const expiresAt = deps.now() + REPLACED_FOR_MS;
                return entries.map((entry) => {
                    if (!isThis(entry) && !isOlder(entry)) return entry;
                    const { pending: _, ...rest } = entry;
                    return isThis(entry) ? rest : { ...rest, expiresAt };
                });
            }),
        drop: ({ device, keyId }) =>
            keep((entry) => entry.device !== device || entry.keyId !== keyId),
        forget: (device) => keep((entry) => entry.device !== device),
        keepOnly: (devices) =>
            keep(
                ({ device, expiresAt }) =>
                    devices.includes(device) && (expiresAt === undefined || expiresAt > deps.now()),
            ),
    };
}

const FORGET_RETRY_MS = 30_000;

/** Tries again until it works: the extension opens notifications with every key that is left. */
export function forgetPairingKeys(
    device: string,
    deps: { store: RelayStore; schedule: (run: () => void, delayMs: number) => unknown },
): void {
    deps.store.forget(device).catch((err: unknown) => {
        console.warn("[taskflow] couldn't delete a pairing's message keys", err);
        deps.schedule(() => forgetPairingKeys(device, deps), FORGET_RETRY_MS);
    });
}

/** This device can't prove that it runs the real app. */
export class RelayUnsupportedError extends Error {}

/** For everything together, Apple's part included. */
const TICKET_TIMEOUT_MS = 20_000;

const UNREADABLE = "The relay's answer can't be read";

/** Empty for anything that isn't an object. */
function fieldsOf(value: unknown): Record<string, unknown> {
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

/** A challenge or a ticket. The computer refuses a registration with anything else. */
function isRelayText(value: unknown): value is string {
    return typeof value === "string" && /^[\w.-]{1,1024}$/.test(value);
}

/** Proves this app to the relay and gets a ticket. Its errors never name the device token. */
export async function requestTicket(
    address: PushAddress,
    deps: {
        url: string;
        fetch: FetchLike;
        attest(text: string): Promise<{ keyId: string; attestation: string }>;
        timeoutMs?: number;
    },
): Promise<RelayTicketResponse> {
    const abort = new AbortController();

    async function ask(path: string, init: FetchInitLike): Promise<unknown> {
        if (abort.signal.aborted) throw new Error("The request was given up");
        const response = await deps
            .fetch(deps.url + path, { ...init, redirect: "manual", signal: abort.signal })
            .catch(() => {
                throw new Error("Couldn't reach the relay");
            });
        if (!response.ok) throw new Error(`The relay answered ${response.status}`);
        // A login page in between answers too.
        return response.json().catch(() => null);
    }

    async function run(): Promise<RelayTicketResponse> {
        const { bundleId, environment } = address;
        // The relay checks the proof against the token in lower case.
        const sent: PushAddress = { token: address.token.toLowerCase(), bundleId, environment };
        const { challenge } = fieldsOf(
            await ask(RELAY_PATHS.challenge, { method: "GET", cache: "no-store" }),
        );
        if (!isRelayText(challenge)) throw new Error(UNREADABLE);
        const { keyId, attestation } = await deps.attest(attestedText(challenge, sent));
        const request: RelayTicketRequest = { ...sent, challenge, keyId, attestation };
        const { ticket, renewAt } = fieldsOf(
            await ask(RELAY_PATHS.ticket, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(request),
            }),
        );
        if (!isRelayText(ticket) || typeof renewAt !== "number") throw new Error(UNREADABLE);
        return { ticket, renewAt };
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    const tooLate = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
            reject(new Error("The relay took too long"));
            abort.abort();
        }, deps.timeoutMs ?? TICKET_TIMEOUT_MS);
    });
    try {
        return await Promise.race([run(), tooLate]);
    } finally {
        clearTimeout(timer);
    }
}
