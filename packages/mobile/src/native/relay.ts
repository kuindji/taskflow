import * as AppIntegrity from "@expo/app-integrity";
import Constants from "expo-constants";
import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import { fetch } from "expo/fetch";

import type { PushRelay } from "../lib/push-connection";
import {
    createRelayStore,
    PUSH_KEYS_STORAGE_KEY,
    RelayUnsupportedError,
    requestTicket,
} from "../lib/relay-access";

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

/** Apple couldn't answer for this key; it asks to try again with the same one. */
let unansweredKey: string | null = null;

function errorCode(err: unknown): unknown {
    return err instanceof Error && "code" in err ? err.code : null;
}

/** Has Apple attest that this is the real app on a real device, for `text`. */
export async function attest(text: string): Promise<{ keyId: string; attestation: string }> {
    if (!AppIntegrity.isSupported) throw new RelayUnsupportedError("No App Attest on this device");
    const keyId = unansweredKey ?? (await AppIntegrity.generateKeyAsync());
    unansweredKey = null;
    try {
        // It hashes the text itself.
        return { keyId, attestation: await AppIntegrity.attestKeyAsync(keyId, text) };
    } catch (err) {
        if (errorCode(err) === "ERR_APP_INTEGRITY_SERVER_UNAVAILABLE") unansweredKey = keyId;
        throw err;
    }
}

function createRelay(url: unknown): PushRelay | null {
    if (typeof url !== "string" || url === "") return null;
    return {
        url,
        store: relayStore,
        requestTicket: (address) => requestTicket(address, { url, fetch, attest }),
        // Not the synchronous one, which can fall back to `Math.random` in development.
        randomBytes: Crypto.getRandomBytesAsync,
    };
}

/** Null when this app was built without one. */
export const pushRelay = createRelay(extra.relayUrl);
