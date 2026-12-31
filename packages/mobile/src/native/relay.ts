import Constants from "expo-constants";
import * as SecureStore from "expo-secure-store";

import { createRelayStore, PUSH_KEYS_STORAGE_KEY } from "../lib/relay-access";

/** `extra` of `app.config.ts`. */
const extra: Record<string, unknown> = Constants.expoConfig?.extra ?? {};

/**
 * In the group the notification extension reads too, also on a locked phone once it was unlocked
 * after a restart.
 */
const OPTIONS: SecureStore.SecureStoreOptions = {
    accessGroup: typeof extra.pushKeyGroup === "string" ? extra.pushKeyGroup : undefined,
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

/** This device's tickets and message keys, in the Keychain. */
export const relayStore = createRelayStore({
    read: () => SecureStore.getItemAsync(PUSH_KEYS_STORAGE_KEY, OPTIONS),
    write: (raw) => SecureStore.setItemAsync(PUSH_KEYS_STORAGE_KEY, raw, OPTIONS),
    now: Date.now,
});
