import * as SecureStore from "expo-secure-store";
import { MACHINES_STORAGE_KEY, parseSavedMachines, type SavedMachine } from "../lib/machines";

const OPTIONS: SecureStore.SecureStoreOptions = {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

/**
 * The saved machines, tokens included, live in the Keychain. A failed read throws (the
 * controller retries it and never saves over it); unreadable contents give an empty list.
 */
export async function loadSavedMachines(): Promise<SavedMachine[]> {
    const raw = await SecureStore.getItemAsync(MACHINES_STORAGE_KEY, OPTIONS);
    const machines = parseSavedMachines(raw);
    if (raw && machines.length === 0) console.warn("[taskflow] saved machines were unreadable");
    return machines;
}

export async function saveSavedMachines(machines: SavedMachine[]): Promise<void> {
    await SecureStore.setItemAsync(MACHINES_STORAGE_KEY, JSON.stringify(machines), OPTIONS);
}
