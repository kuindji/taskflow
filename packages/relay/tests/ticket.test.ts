import { beforeAll, describe, expect, test } from "bun:test";
import { createChallenge } from "../src/challenge";
import { deriveKeys, type RelayKeys } from "../src/secrets";
import { openTicket, sealTicket, ticketIdFor, type Ticket } from "../src/ticket";
import { randomSecret, withChangedCharacter } from "./helpers";

const NOW = Date.UTC(2026, 11, 31);
const YEAR = 365 * 24 * 60 * 60_000;

const secret = randomSecret();
let keys: RelayKeys;
let ticket: Ticket;
let sealed: string;

beforeAll(async () => {
    keys = await deriveKeys(secret);
    ticket = {
        id: await ticketIdFor(keys, await createChallenge(keys, NOW)),
        token: "ab".repeat(32),
        bundleId: "com.example.app",
        environment: "production",
        issuedAt: NOW,
    };
    sealed = await sealTicket(keys, ticket);
});

describe("ticketIdFor", () => {
    test("gives the same ID for the same challenge only", async () => {
        const challenge = await createChallenge(keys, NOW);
        const id = await ticketIdFor(keys, challenge);
        expect(await ticketIdFor(keys, challenge)).toBe(id);
        expect(await ticketIdFor(keys, await createChallenge(keys, NOW))).not.toBe(id);
    });
});

describe("sealed ticket", () => {
    test("opens to what was sealed", async () => {
        expect(await openTicket(keys, sealed, NOW)).toEqual(ticket);
    });

    test("is different text every time", async () => {
        expect(await sealTicket(keys, ticket)).not.toBe(sealed);
    });

    test("doesn't show the device token", () => {
        const bytes = Buffer.from(sealed.slice(3), "base64url").toString("latin1");
        expect(sealed).not.toContain(ticket.token);
        expect(bytes).not.toContain(ticket.token);
    });

    test("opens under the previous secret while that is set", async () => {
        const next = randomSecret();
        expect(await openTicket(await deriveKeys(next, secret), sealed, NOW)).toEqual(ticket);
        expect(await openTicket(await deriveKeys(next), sealed, NOW)).toBeNull();
        for (const none of ["", "\n"]) {
            expect(await openTicket(await deriveKeys(next, none), sealed, NOW)).toBeNull();
        }
    });

    test("is sealed with the current secret, not the previous one", async () => {
        const next = randomSecret();
        const renewed = await sealTicket(await deriveKeys(next, secret), ticket);
        expect(await openTicket(await deriveKeys(next), renewed, NOW)).toEqual(ticket);
        expect(await openTicket(keys, renewed, NOW)).toBeNull();
    });

    test("lasts 365 days", async () => {
        expect(await openTicket(keys, sealed, NOW + YEAR)).toEqual(ticket);
        expect(await openTicket(keys, sealed, NOW + YEAR + 1)).toBeNull();
    });

    test("is refused with any character changed", async () => {
        for (let index = 0; index < sealed.length; index++) {
            for (const bit of ["highest", "lowest"] as const) {
                const changed = withChangedCharacter(sealed, index, bit);
                expect(await openTicket(keys, changed, NOW)).toBeNull();
            }
        }
    });

    test("is refused when it isn't one", async () => {
        for (const text of [
            "",
            "t1.",
            "t1.AAAA",
            `t2.${sealed.slice(3)}`,
            sealed.slice(3),
            sealed.slice(0, -4),
            await createChallenge(keys, NOW),
            `t1.${await createChallenge(keys, NOW)}`,
            `t1.${"é".repeat(40)}`,
        ]) {
            expect(await openTicket(keys, text, NOW)).toBeNull();
        }
    });
});
