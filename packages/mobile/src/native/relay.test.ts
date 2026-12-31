import { beforeEach, describe, expect, mock, test } from "bun:test";

import { RelayUnsupportedError } from "../lib/relay-access";

const apple = {
    isSupported: true,
    keys: 0,
    attested: [] as string[][],
    failure: null as string | null,
};
const keychain: { options: unknown[] } = { options: [] };

await mock.module("@expo/app-integrity", () => ({
    get isSupported() {
        return apple.isSupported;
    },
    generateKeyAsync: () => Promise.resolve(`key-${++apple.keys}`),
    attestKeyAsync: (keyId: string, text: string) => {
        apple.attested.push([keyId, text]);
        return apple.failure === null
            ? Promise.resolve("proof")
            : Promise.reject(Object.assign(new Error("no"), { code: apple.failure }));
    },
}));
await mock.module("expo-constants", () => ({
    default: {
        expoConfig: {
            extra: { pushKeyGroup: "TEAM.app.push", relayUrl: "https://relay.example" },
        },
    },
}));
await mock.module("expo-crypto", () => ({
    getRandomBytesAsync: (count: number) => Promise.resolve(new Uint8Array(count)),
}));
await mock.module("expo-secure-store", () => ({
    AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 4,
    getItemAsync: (_: string, options: unknown) => {
        keychain.options.push(options);
        return Promise.resolve(null);
    },
    setItemAsync: (_: string, __: string, options: unknown) => {
        keychain.options.push(options);
        return Promise.resolve();
    },
}));
await mock.module("expo/fetch", () => ({ fetch: () => Promise.reject(new Error("offline")) }));

const { attest, pushRelay, relayStore } = await import("./relay");

async function failure(promise: Promise<unknown>): Promise<unknown> {
    return promise.then(
        () => null,
        (err: unknown) => err,
    );
}

beforeEach(() => {
    Object.assign(apple, { isSupported: true, keys: 0, attested: [], failure: null });
});

describe("attesting", () => {
    test("uses a new key each time, and passes the text as it is", async () => {
        expect(await attest("one")).toEqual({ keyId: "key-1", attestation: "proof" });
        expect(await attest("two")).toEqual({ keyId: "key-2", attestation: "proof" });
        expect(apple.attested).toEqual([
            ["key-1", "one"],
            ["key-2", "two"],
        ]);
    });

    test("keeps the key when Apple's server is unavailable", async () => {
        apple.failure = "ERR_APP_INTEGRITY_SERVER_UNAVAILABLE";
        await failure(attest("one"));
        await failure(attest("two"));
        apple.failure = null;
        await attest("three");
        await attest("four");
        expect(apple.attested.map(([keyId]) => keyId)).toEqual([
            "key-1",
            "key-1",
            "key-1",
            "key-2",
        ]);
    });

    test("makes a new key after any other error", async () => {
        apple.failure = "ERR_APP_INTEGRITY_INVALID_KEY";
        await failure(attest("one"));
        apple.failure = null;
        expect((await attest("two")).keyId).toBe("key-2");
    });

    test("says so when the device has no App Attest", async () => {
        apple.isSupported = false;
        expect(await failure(attest("one"))).toBeInstanceOf(RelayUnsupportedError);
        expect(apple.keys).toBe(0);
    });
});

test("the keys are in the extension's group, readable after the first unlock", async () => {
    await relayStore.add({
        device: "pair",
        url: "https://relay.example",
        token: "aa",
        ticket: "t",
        renewAt: 1,
        keyId: "k",
        secret: "s",
    });
    const options = { accessGroup: "TEAM.app.push", keychainAccessible: 4 };
    expect(keychain.options).toEqual([options, options]);
    expect(pushRelay?.url).toBe("https://relay.example");
});
