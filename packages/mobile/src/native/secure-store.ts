import * as SecureStore from "expo-secure-store";
import { MACHINES_STORAGE_KEY, parseSavedMachines, type SavedMachine } from "../lib/machines";

/**
 * Readable on a locked phone, once it was unlocked after a restart: the buttons on a notification
 * answer from there (`modules/taskflow-push-answer`).
 */
const OPTIONS: SecureStore.SecureStoreOptions = {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

/**
 * The saved machines, tokens included, live in the Keychain. A failed read throws (the
 * controller retries it and never saves over it); unreadable contents give an empty list.
 */
export async function loadSavedMachines(): Promise<SavedMachine[]> {
    const raw = await SecureStore.getItemAsync(MACHINES_STORAGE_KEY, OPTIONS);
    const machines = parseSavedMachines(raw);
    if (raw && machines.length === 0) console.warn("[taskflow] saved machines were unreadable");
    if (raw) {
        // An item keeps the protection it was saved with, so an older one is saved again. Nothing
        // else saves before the list is loaded.
        await SecureStore.setItemAsync(MACHINES_STORAGE_KEY, raw, OPTIONS).catch((err: unknown) => {
            console.warn("[taskflow] couldn't save the machines again", err);
        });
    }
    return machines;
}

export async function saveSavedMachines(machines: SavedMachine[]): Promise<void> {
    await SecureStore.setItemAsync(MACHINES_STORAGE_KEY, JSON.stringify(machines), OPTIONS);
}
