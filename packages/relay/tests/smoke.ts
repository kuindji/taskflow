/**
 * `bun tests/smoke.ts` runs the relay in Cloudflare's own runtime on this computer, which the tests
 * can't do. It needs no account, deploys nothing and never contacts Apple.
 */
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    attestedText,
    RELAY_PATHS,
    type PushAddress,
    type RelayChallengeResponse,
    type RelaySendRequest,
    type RelayTicketRequest,
    type RelayTicketResponse,
} from "@taskflow/shared/push-relay";
import { createFakeAttestation } from "./fake-attestation";
import { APPLE_HEADER, randomSecret, ROOT_HEADER } from "./helpers";

const TEAM_ID = "TEAM123456";
const ADDRESS: PushAddress = {
    token: "ab".repeat(32),
    bundleId: "com.bearingkind.taskflow.dev",
    environment: "development",
};
const PACKAGE = join(import.meta.dir, "..");
const START_TIMEOUT_MS = 40_000;

interface Received {
    path: string;
    headers: Headers;
}

const temporary = await mkdtemp(join(tmpdir(), "relay-smoke-"));
const children: Bun.Subprocess[] = [];

async function freePort(): Promise<number> {
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
    const { port } = server;
    await server.stop(true);
    if (!port) throw new Error("no free port");
    return port;
}

/** Runs an entry as the dev deployment, with throwaway secrets, and gives its address. */
async function start(entry: string, secrets: string): Promise<string> {
    const port = await freePort();
    const child = Bun.spawn(
        [
            join(PACKAGE, "node_modules/.bin/wrangler"),
            ...["dev", entry, "--env", "dev", "--local", "--ip", "127.0.0.1"],
            ...["--port", String(port), "--inspector-port", String(await freePort())],
            ...["--env-file", secrets, "--persist-to", join(temporary, String(port))],
        ],
        {
            cwd: PACKAGE,
            env: {
                // Nothing else, so neither a login nor a setting of this computer has a say.
                PATH: process.env.PATH,
                HOME: temporary,
                CI: "1",
                WRANGLER_HIDE_BANNER: "true",
            },
            stdin: "ignore",
            stdout: "ignore",
            stderr: "inherit",
        },
    );
    children.push(child);
    const origin = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + START_TIMEOUT_MS;
    while (Date.now() < deadline && child.exitCode === null) {
        const answered = await fetch(origin).then(
            () => true,
            () => false,
        );
        if (answered) return origin;
        await Bun.sleep(100);
    }
    throw new Error(`${entry} didn't start`);
}

async function readChallenge(response: Response): Promise<string> {
    assert.equal(response.status, 200);
    return ((await response.json()) as RelayChallengeResponse).challenge;
}

/** The entry that is deployed. */
async function checkDeployedEntry(origin: string): Promise<void> {
    const ask = () => fetch(origin + RELAY_PATHS.challenge);
    assert.match(await readChallenge(await ask()), /^\w+\.[\w-]+\.[\w-]+$/);
    const statuses = await Promise.all(
        Array.from({ length: 12 }, async () => (await ask()).status),
    );
    assert.ok(statuses.includes(429), "the limit binding doesn't count");
    console.log("ok: a challenge, and the limit on them");
}

async function checkTickets(origin: string, apple: string, received: Received[]): Promise<void> {
    const challenge = await readChallenge(await fetch(origin + RELAY_PATHS.challenge));
    const { root, ...proof } = await createFakeAttestation({
        appId: `${TEAM_ID}.${ADDRESS.bundleId}`,
        clientData: attestedText(challenge, ADDRESS),
        environment: ADDRESS.environment,
        now: Date.now(),
        category: 3,
    });
    const post = (path: string, body: RelayTicketRequest | RelaySendRequest) =>
        fetch(origin + path, {
            method: "POST",
            headers: { [ROOT_HEADER]: btoa(root), [APPLE_HEADER]: apple },
            body: JSON.stringify(body),
        });

    const request = { ...ADDRESS, challenge, ...proof };
    const issued = await post(RELAY_PATHS.ticket, request);
    assert.equal(issued.status, 200);
    const { ticket } = (await issued.json()) as RelayTicketResponse;
    console.log("ok: a ticket for a good proof");

    const bytes = Buffer.from(proof.attestation, "base64");
    // Within the last part, the data the certificate vouches for.
    bytes[bytes.length - 100] ^= 1;
    const changed = { ...request, attestation: bytes.toString("base64") };
    assert.equal((await post(RELAY_PATHS.ticket, changed)).status, 403);
    console.log("ok: none for a changed one");

    const sent = await post(RELAY_PATHS.send, {
        ticket,
        envelope: { v: 1, k: "k".repeat(11), n: "n".repeat(16), c: "c".repeat(24) },
        group: "0123456789abcdef".repeat(2),
        expiresAt: Date.now() + 60_000,
    });
    assert.deepEqual([sent.status, await sent.json()], [200, { ok: true }]);
    assert.equal(received.length, 1);
    assert.equal(received[0].path, `/3/device/${ADDRESS.token}`);
    assert.equal(received[0].headers.get("apns-topic"), ADDRESS.bundleId);
    assert.match(received[0].headers.get("authorization") ?? "", /^bearer /);
    console.log("ok: a notification reaches Apple's place");
}

const received: Received[] = [];
const apple = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
        const { pathname: path } = new URL(request.url);
        received.push({ path, headers: new Headers(request.headers) });
        return new Response();
    },
});
try {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const secrets = join(temporary, "secrets.env");
    const p8 = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    await Bun.write(
        secrets,
        [
            `APNS_KEY="${p8.replaceAll("\n", "\\n")}"`,
            "APNS_KEY_ID=ABC1234567",
            `APNS_TEAM_ID=${TEAM_ID}`,
            `SEALING_SECRET=${randomSecret()}`,
        ].join("\n"),
    );
    const [deployed, tickets] = await Promise.all([
        start("src/index.ts", secrets),
        start("tests/smoke-worker.ts", secrets),
    ]);
    await Promise.all([
        checkDeployedEntry(deployed),
        checkTickets(tickets, apple.url.origin, received),
    ]);
} finally {
    for (const child of children) child.kill();
    await Promise.all(children.map((child) => child.exited));
    await apple.stop(true);
    await rm(temporary, { recursive: true, force: true });
}
