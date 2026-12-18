/**
 * Per-backend teardown. A reset MUST drop only the named backend's state: in
 * aggregate mode a reset that clears everything looks correct until a second
 * machine is attached, and then quietly wipes it.
 */
type BackendReset = (backendId: string) => void;
type BackendRekey = (fromId: string, toId: string) => void;

const resets = new Map<string, BackendReset>();
const rekeys = new Map<string, BackendRekey>();

export function registerBackendReset(name: string, reset: BackendReset): void {
    resets.set(name, reset);
}

export function resetBackend(backendId: string): void {
    for (const reset of resets.values()) reset(backendId);
}

export function registerBackendRekey(name: string, rekey: BackendRekey): void {
    rekeys.set(name, rekey);
}

export function rekeyBackendStores(fromId: string, toId: string): void {
    if (fromId === toId) return;
    for (const rekey of rekeys.values()) rekey(fromId, toId);
}

export function registeredResetNames(): string[] {
    return [...resets.keys()];
}
