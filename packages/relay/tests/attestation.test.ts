import "reflect-metadata";
import { describe, expect, test } from "bun:test";
import { X509Certificate } from "@peculiar/x509";
import {
    APPLE_ROOT,
    AttestationError,
    readAttestation,
    verifyAttestation,
    type AttestationInput,
} from "../src/attestation";
import { concatBytes, utf8, type Bytes } from "../src/bytes";
import apple from "./apple-example.json";
import { AUTH_DATA, createFakeAttestation, type FakeAttestationOptions } from "./fake-attestation";

const NOW = Date.UTC(2026, 11, 31);
const base = {
    appId: "TEAM123456.com.example.app",
    clientData: "challenge\ntoken",
    environment: "production",
    now: NOW,
} as const;

/** Why a proof is refused, or null when it is accepted. */
async function refusal(verification: Promise<void>): Promise<string | null> {
    try {
        await verification;
        return null;
    } catch (error) {
        if (!(error instanceof AttestationError)) throw error;
        return error.message;
    }
}

/** Makes a proof with `made` changed and checks it with `asked` changed. */
async function check(
    made: Partial<FakeAttestationOptions> = {},
    asked: Partial<AttestationInput> = {},
): Promise<string | null> {
    const options = { ...base, ...made };
    const { environment } = options;
    const fake = await createFakeAttestation(options);
    return refusal(verifyAttestation({ ...base, environment, ...fake, ...asked }));
}

function overwrite(offset: number, bytes: Bytes): (authData: Bytes) => Bytes {
    return (authData) => {
        const changed = authData.slice();
        changed.set(bytes, offset);
        return changed;
    };
}

describe("a good proof", () => {
    test("passes without extensions, as older iOS versions send it", async () => {
        expect(await check()).toBeNull();
        expect(await check({ environment: "development" })).toBeNull();
    });

    test("passes with the category that fits the environment", async () => {
        expect(await check({ category: 2 })).toBeNull();
        expect(await check({ category: 4 })).toBeNull();
        expect(await check({ environment: "development", category: 3 })).toBeNull();
    });

    test("passes with the sandbox marker in development", async () => {
        const changeAuthData = overwrite(AUTH_DATA.aaguid, utf8("appattestsandbox"));
        expect(await check({ environment: "development", changeAuthData })).toBeNull();
    });
});

describe("the format", () => {
    test("must be Apple's", async () => {
        expect(await check({ format: "packed" })).toBe("not an App Attest proof");
    });

    test("has exactly two certificates", async () => {
        expect(await check({ certificates: "leaf" })).toBe("not an App Attest proof");
        expect(await check({ certificates: "root" })).toBe("not an App Attest proof");
    });

    test("is base64 of CBOR", async () => {
        expect(await check({}, { attestation: "***" })).toBe("not base64");
        expect(await check({}, { keyId: "***" })).toBe("not base64");
        expect(await check({}, { attestation: "" })).toBe("unreadable proof");
        expect(await check({}, { attestation: btoa("no CBOR") })).toBe("unreadable proof");
        expect(await check({}, { attestation: "AQ==" })).toBe("not an App Attest proof");
    });
});

describe("the certificates", () => {
    test("must come from the intermediate that was sent", async () => {
        expect(await check({ foreignLeaf: true })).toBe("untrusted certificate");
    });

    test("must lead to Apple's root unless a test gives its own", async () => {
        expect(await check({}, { root: undefined })).toBe("untrusted certificate");
        expect(await check({ certificates: "root" }, { root: undefined })).not.toBeNull();
    });

    test("must be within their dates", async () => {
        for (const expired of ["leaf", "intermediate", "root"] as const) {
            expect(await check({ expired })).toBe("untrusted certificate");
        }
        const day = 24 * 60 * 60_000;
        expect(await check({}, { now: NOW + 2 * day })).toBe("untrusted certificate");
        expect(await check({}, { now: NOW - 2 * day })).toBe("untrusted certificate");
    });

    test("must have a CA in the middle", async () => {
        expect(await check({ intermediateIsNoCa: true })).toBe("intermediate is no CA");
    });
});

describe("the proof", () => {
    test("must be for this text", async () => {
        expect(await check({}, { clientData: "challenge\nother" })).toBe(
            "made for another request",
        );
        expect(await check({ withoutNonce: true })).toBe("made for another request");
    });

    test("must be for this key", async () => {
        const other = Buffer.from(new Uint8Array(32)).toString("base64");
        expect(await check({}, { keyId: other })).toBe("another key");
    });

    test("must be for this app", async () => {
        expect(await check({}, { appId: "TEAM123456.com.example.other" })).toBe("another app");
    });

    test("must be from a new key", async () => {
        const changeAuthData = overwrite(AUTH_DATA.counter, new Uint8Array([0, 0, 0, 1]));
        expect(await check({ changeAuthData })).toBe("key already used");
    });

    test("must be for this environment", async () => {
        expect(await check({}, { environment: "development" })).toBe("another environment");
        expect(await check({ environment: "development" }, { environment: "production" })).toBe(
            "another environment",
        );
    });

    test("must name the key as its credential", async () => {
        const changeAuthData = overwrite(AUTH_DATA.credentialId, new Uint8Array([1, 2, 3, 4]));
        expect(await check({ changeAuthData })).toBe("another credential");
    });

    test("must be from a build distributed the right way", async () => {
        for (const category of [0, 1, 3, 5]) {
            expect(await check({ category })).toBe("another kind of build");
        }
        for (const category of [2, 4]) {
            expect(await check({ environment: "development", category })).toBe(
                "another kind of build",
            );
        }
    });

    test("must have a category it can read, if any", async () => {
        const changeAuthData = (authData: Bytes) => {
            const changed = authData.slice();
            changed.set([1], changed.length - 1); // 2 becomes 2 + 2^24
            return changed;
        };
        expect(await check({ category: 2, changeAuthData })).toBe("another kind of build");
    });

    test("must have a category of four bytes, if any", async () => {
        const changeAuthData = (authData: Bytes) => {
            const changed = authData.slice(0, -1);
            changed.set([0x43], changed.length - 4); // a string of 3 bytes instead of 4
            return changed;
        };
        expect(await check({ category: 2, changeAuthData })).toBe("unreadable authenticator data");
    });

    test("must have a map for its public key", async () => {
        const changeAuthData = (authData: Bytes) =>
            concatBytes(authData.slice(0, AUTH_DATA.publicKey), new Uint8Array([1]));
        expect(await check({ changeAuthData })).toBe("unreadable authenticator data");
    });

    test("must end after its last map", async () => {
        const changeAuthData = (authData: Bytes) => concatBytes(authData, new Uint8Array([0xa0]));
        expect(await check({ category: 2, changeAuthData })).toBe("unreadable authenticator data");
        const addNumber = (authData: Bytes) => concatBytes(authData, new Uint8Array([1]));
        expect(await check({ changeAuthData: addNumber })).toBe("unreadable authenticator data");
    });

    test("must not be cut short", async () => {
        for (const length of [0, 20, AUTH_DATA.aaguid + 4, AUTH_DATA.credentialId - 1]) {
            const changeAuthData = (authData: Bytes) => authData.slice(0, length);
            expect(await check({ changeAuthData })).not.toBeNull();
        }
        for (const length of [AUTH_DATA.publicKey, AUTH_DATA.publicKey + 10]) {
            const changeAuthData = (authData: Bytes) => authData.slice(0, length);
            expect(await check({ changeAuthData })).toBe("unreadable proof");
        }
    });
});

describe("Apple", () => {
    // Apple's example is of a system app, and its certificate is over the challenge itself rather
    // than the challenge's hash. So it can't pass `verifyAttestation`; everything below that can.
    const example = {
        attestation: apple.attestation,
        keyId: apple.keyId,
        appId: apple.appId,
        now: Date.UTC(2026, 3, 21),
    };

    test("the root is Apple's", async () => {
        const hash = await new X509Certificate(APPLE_ROOT).getThumbprint("SHA-256");
        expect(Buffer.from(hash).toString("hex")).toBe(
            "1cb9823ba28ba6ad2d33a006941de2ae4f513ef1d4e831b9f7e0fa7b6242c932",
        );
    });

    test("the published example passes with Apple's own root", async () => {
        const app = await readAttestation({ ...example, clientDataHash: utf8(apple.challenge) });
        expect(app).toEqual({ marker: "appattest\0\0\0\0\0\0\0", category: 1 });
    });

    test("the published example fails with a changed challenge", async () => {
        const clientDataHash = utf8(apple.challenge.replace("example", "exbmple"));
        const reading = readAttestation({ ...example, clientDataHash });
        expect(await refusal(reading.then(() => undefined))).toBe("made for another request");
    });
});
