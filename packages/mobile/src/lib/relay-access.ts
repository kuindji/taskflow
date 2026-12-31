/** How this device lets its computers reach it through the push relay. */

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
