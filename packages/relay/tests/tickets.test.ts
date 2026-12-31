import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { attestedText, type RelayTicketRequest } from "@taskflow/shared/push-relay";
import { createChallenge } from "../src/challenge";
import { deriveKeys } from "../src/secrets";
import { openTicket, ticketIdFor, type Ticket } from "../src/ticket";
import { issueTicket } from "../src/tickets";
import { createFakeAttestation } from "./fake-attestation";
import { BUNDLE_ID, captureLog, fakeApple, fakeEnv, TEAM_ID, type FakeEnv } from "./fake-env";

const NOW = Date.UTC(2026, 11, 31);
const DAY = 24 * 60 * 60_000;
const TOKEN = "ab".repeat(32);

let env: FakeEnv;
let log: ReturnType<typeof captureLog>;

beforeEach(() => {
    env = fakeEnv();
    log = captureLog();
});
afterEach(() => {
    log.restore();
});

interface Proof {
    request: RelayTicketRequest;
    root: string;
}

/** What a phone sends, all of it true to the proof. */
async function prove(changes: Partial<RelayTicketRequest> = {}): Promise<Proof> {
    const address = {
        token: TOKEN,
        bundleId: changes.bundleId ?? BUNDLE_ID,
        environment: changes.environment ?? ("production" as const),
    };
    const challenge =
        changes.challenge ?? (await createChallenge(await deriveKeys(env.SEALING_SECRET), NOW));
    const { attestation, keyId, root } = await createFakeAttestation({
        appId: `${TEAM_ID}.${address.bundleId}`,
        clientData: attestedText(challenge, address),
        environment: address.environment,
        now: NOW,
    });
    return { request: { ...address, challenge, attestation, keyId }, root };
}

function issue({ request, root }: Proof, now = NOW) {
    const deps = { fetch: fakeApple().fetch, now: () => now, attestationRoot: root };
    return issueTicket(request, env, deps);
}

async function open(ticket: string | undefined): Promise<Ticket | null> {
    return openTicket(await deriveKeys(env.SEALING_SECRET), ticket ?? "", NOW);
}

describe("issueTicket", () => {
    test("gives a ticket for the phone that proved itself", async () => {
        const proof = await prove();
        const answer = await issue(proof);
        expect(answer?.renewAt).toBe(NOW + 30 * DAY);
        expect(await open(answer?.ticket)).toEqual({
            id: await ticketIdFor(await deriveKeys(env.SEALING_SECRET), proof.request.challenge),
            token: TOKEN,
            bundleId: BUNDLE_ID,
            environment: "production",
            issuedAt: NOW,
        });
    });

    test("gives the same ticket ID for the same proof", async () => {
        const proof = await prove();
        const [first, second] = [await issue(proof), await issue(proof, NOW + 60_000)];
        const id = (await open(first?.ticket))?.id;
        expect(id).toBeString();
        expect((await open(second?.ticket))?.id).toBe(id);
    });

    test("accepts a team ID entered with a line break", async () => {
        env.APNS_TEAM_ID += "\n";
        expect(await issue(await prove())).not.toBeNull();
    });

    test.each<[string, () => Promise<Proof>, number]>([
        ["an old challenge", () => prove(), NOW + 5 * 60_000 + 1],
        ["a challenge from elsewhere", () => prove({ challenge: "a.b.c" }), NOW],
        ["another bundle", () => prove({ bundleId: "com.example.other" }), NOW],
        ["another environment", () => prove({ environment: "development" }), NOW],
        [
            "a changed token",
            async () => {
                const { request, root } = await prove();
                return { request: { ...request, token: "cd".repeat(32) }, root };
            },
            NOW,
        ],
        [
            "a blocked token",
            () => {
                env.BLOCKED = createHash("sha256").update(TOKEN).digest("hex").slice(0, 32);
                return prove();
            },
            NOW,
        ],
        [
            "a proof Apple doesn't vouch for",
            async () => ({ ...(await prove()), root: (await prove()).root }),
            NOW,
        ],
    ])("refuses %s, and only the log says why", async (_, make, now) => {
        const proof = await make();
        expect(await issue(proof, now)).toBeNull();
        expect(log.lines()).toHaveLength(1);
        const { challenge, attestation, keyId } = proof.request;
        for (const text of [proof.request.token, challenge, attestation, keyId]) {
            expect(log.lines()[0]).not.toContain(text);
        }
    });
});
