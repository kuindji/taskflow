import type { PushAlertData } from "@taskflow/shared";

/** One paired machine. `token` is null once the machine revoked this device: the entry stays, so the owner sees which machine to pair again. */
export interface SavedMachine {
    id: string;
    label: string;
    origin: string;
    token: string | null;
    pairedAt: string;
}

/**
 * The saved machines and the one to reconnect to. Stored in two places, as the spec says:
 * `machines` in the Keychain (`MACHINES_STORAGE_KEY`), `lastUsedId` as a plain preference.
 */
export interface MachineList {
    machines: SavedMachine[];
    lastUsedId: string | null;
}

export const MACHINES_STORAGE_KEY = "taskflow.machines.v1";

function newMachineId(): string {
    return `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Adds a machine, or replaces the token and label of the one with the same origin (its id stays). */
export function upsertMachine(
    list: MachineList,
    m: Omit<SavedMachine, "id"> & { id?: string },
): MachineList {
    const existing = list.machines.find((entry) => entry.origin === m.origin);
    if (existing) {
        return {
            ...list,
            machines: list.machines.map((entry) =>
                entry === existing
                    ? { ...entry, label: m.label, token: m.token, pairedAt: m.pairedAt }
                    : entry,
            ),
        };
    }
    const added: SavedMachine = {
        id: m.id ?? newMachineId(),
        label: m.label,
        origin: m.origin,
        token: m.token,
        pairedAt: m.pairedAt,
    };
    return { ...list, machines: [...list.machines, added] };
}

/** Drops the token and keeps the entry and `lastUsedId`. */
export function markRevoked(list: MachineList, id: string): MachineList {
    return {
        ...list,
        machines: list.machines.map((entry) =>
            entry.id === id ? { ...entry, token: null } : entry,
        ),
    };
}

export function removeMachine(list: MachineList, id: string): MachineList {
    return {
        machines: list.machines.filter((entry) => entry.id !== id),
        lastUsedId: list.lastUsedId === id ? null : list.lastUsedId,
    };
}

/** This device's public ID on a machine: its token's part before the dot. */
export function pairingId(machine: SavedMachine): string | null {
    return machine.token?.split(".")[0] || null;
}

/** The machine a notification came from; null once it no longer knows this device. */
export function machineOfPush(
    machines: readonly SavedMachine[],
    data: PushAlertData,
): SavedMachine | null {
    return machines.find((machine) => pairingId(machine) === data.device) ?? null;
}

export function renameMachine(list: MachineList, id: string, label: string): MachineList {
    return {
        ...list,
        machines: list.machines.map((entry) => (entry.id === id ? { ...entry, label } : entry)),
    };
}

function isSavedMachine(value: unknown): value is SavedMachine {
    if (typeof value !== "object" || value === null) return false;
    const r = value as Record<string, unknown>;
    return (
        typeof r.id === "string" &&
        typeof r.label === "string" &&
        typeof r.origin === "string" &&
        (typeof r.token === "string" || r.token === null) &&
        typeof r.pairedAt === "string"
    );
}

/** Reads the stored machines array; anything unreadable gives an empty list, entries of the wrong shape are dropped. */
export function parseSavedMachines(raw: string | null): SavedMachine[] {
    if (!raw) return [];
    try {
        const data: unknown = JSON.parse(raw);
        return Array.isArray(data) ? data.filter(isSavedMachine) : [];
    } catch {
        return [];
    }
}
