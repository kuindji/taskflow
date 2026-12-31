import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import {
    DEFAULT_PHONE_ALERT_SETTINGS,
    formatPairingLink,
    type MobilePushRegisterPayload,
    type PushRelayAccess,
} from "@taskflow/shared";
import { expectRejects } from "../../../tests/expect-rejects";
import { MobileAuthService } from "../mobile-auth";

const DAY_MS = 24 * 60 * 60 * 1000;

describe("MobileAuthService", () => {
    let tempDir: string;
    let sessionsFile: string;

    beforeEach(async () => {
        tempDir = await mkdtemp(join(tmpdir(), "taskflow-mobile-auth-"));
        sessionsFile = join(tempDir, "mobile-sessions-main.json");
    });

    afterEach(async () => {
        await rm(tempDir, { recursive: true, force: true });
    });

    test("single-use code consumption is atomic even under concurrent exchanges", async () => {
        const auth = new MobileAuthService({ sessionsFile });
        const pair = auth.createPairingCode("https://mac.tail.ts.net");
        expect(pair.url).toBe(formatPairingLink("https://mac.tail.ts.net", pair.code));

        const [first, second] = await Promise.all([
            auth.exchangeCode(pair.code, "iPhone 15 Pro"),
            auth.exchangeCode(pair.code, "Attacker"),
        ]);
        const successes = [first, second].filter((r) => r.ok);
        const failures = [first, second].filter((r) => !r.ok);
        expect(successes).toHaveLength(1);
        expect(failures).toHaveLength(1);
        expect(failures[0]).toEqual({ ok: false, reason: "invalid-code" });

        // Subsequent reuse also fails
        expect(await auth.exchangeCode(pair.code, "Retry")).toEqual({
            ok: false,
            reason: "invalid-code",
        });
    });

    test("pairing codes expire after 5 minutes and cap at 5 active codes", async () => {
        let nowMs = 1_700_000_000_000;
        const auth = new MobileAuthService({ sessionsFile, now: () => nowMs });

        const codes = Array.from({ length: 6 }, () => {
            nowMs += 10;
            return auth.createPairingCode("https://mac.tail.ts.net").code;
        });

        // Oldest (index 0) was evicted when 6th was created
        expect(await auth.exchangeCode(codes[0], "Old")).toEqual({
            ok: false,
            reason: "invalid-code",
        });

        // Newest (index 5) works before TTL
        const okRes = await auth.exchangeCode(codes[5], "Newest");
        expect(okRes.ok).toBe(true);

        // Remaining code expires after 5 minutes
        nowMs += 5 * 60 * 1000 + 1;
        expect(await auth.exchangeCode(codes[4], "Expired")).toEqual({
            ok: false,
            reason: "invalid-code",
        });
    });

    test("sliding-window rate limit allows 10 attempts/min and recovers after 60s", async () => {
        let nowMs = 1_700_000_000_000;
        const auth = new MobileAuthService({ sessionsFile, now: () => nowMs });
        const pair = auth.createPairingCode("https://mac.tail.ts.net");

        for (let i = 0; i < 10; i += 1) {
            const res = await auth.exchangeCode(`wrong-${i}`, "Phone");
            expect(res).toEqual({ ok: false, reason: "invalid-code" });
            nowMs += 1_000;
        }

        // 11th attempt within 60 seconds is rate-limited even with a valid code
        expect(await auth.exchangeCode(pair.code, "Phone")).toEqual({
            ok: false,
            reason: "rate-limited",
        });

        // Advance past window -> succeeds
        nowMs += 60_000;
        const res = await auth.exchangeCode(pair.code, "Phone");
        expect(res.ok).toBe(true);
    });

    test("persists hashed sessions with mode 0o600, verifies bearer tokens, and expires after 90 days", async () => {
        let nowMs = 1_700_000_000_000;
        const auth = new MobileAuthService({ sessionsFile, now: () => nowMs });
        const pair = auth.createPairingCode("https://mac.tail.ts.net");
        const exchanged = await auth.exchangeCode(pair.code, "  My iPhone  ");
        expect(exchanged.ok).toBe(true);
        if (!exchanged.ok) throw new Error("expected ok");

        expect(exchanged.device.deviceName).toBe("My iPhone");
        expect(exchanged.token).toContain(".");

        // File must be mode 0o600 on POSIX and must NOT contain plaintext secret
        const raw = await readFile(sessionsFile, "utf-8");
        expect(raw).not.toContain(exchanged.token.split(".")[1]);
        if (process.platform !== "win32") {
            const info = await stat(sessionsFile);
            expect(info.mode & 0o777).toBe(0o600);
        }

        // Reload into fresh service instance
        const reloaded = new MobileAuthService({ sessionsFile, now: () => nowMs });
        await reloaded.init();
        expect(reloaded.isSessionActive(exchanged.device.id)).toBe(true);
        expect(reloaded.verifyBearerToken(exchanged.token)?.mobileSessionId).toBe(
            exchanged.device.id,
        );
        expect(
            reloaded.verifyBearerToken(`${exchanged.device.id}.wrongsecret1234567890`),
        ).toBeNull();
        expect(reloaded.listDevices(new Set([exchanged.device.id]))[0]?.connected).toBe(true);

        // Expire after 90 days
        nowMs += 90 * 24 * 60 * 60 * 1000 + 1;
        expect(reloaded.isSessionActive(exchanged.device.id)).toBe(false);
        expect(reloaded.verifyBearerToken(exchanged.token)).toBeNull();
        await reloaded.flush();
    });

    test("revokeDevice and revokeAll invalidate immediately and fire callbacks synchronously", async () => {
        const revokedDevices: string[] = [];
        let revokedAllCount = 0;
        const auth = new MobileAuthService({
            sessionsFile,
            onRevokeDevice: (id) => revokedDevices.push(id),
            onRevokeAll: () => {
                revokedAllCount += 1;
            },
        });

        const p1 = auth.createPairingCode("https://mac.tail.ts.net");
        const p2 = auth.createPairingCode("https://mac.tail.ts.net");
        const s1 = await auth.exchangeCode(p1.code, "Phone 1");
        const s2 = await auth.exchangeCode(p2.code, "Phone 2");
        if (!s1.ok || !s2.ok) throw new Error("expected ok");

        expect(await auth.revokeDevice(s1.device.id)).toBe(true);
        expect(revokedDevices).toEqual([s1.device.id]);
        expect(auth.isSessionActive(s1.device.id)).toBe(false);
        expect(auth.verifyBearerToken(s1.token)).toBeNull();
        expect(auth.isSessionActive(s2.device.id)).toBe(true);

        const count = await auth.revokeAll();
        expect(count).toBe(1);
        expect(revokedAllCount).toBe(1);
        expect(auth.isSessionActive(s2.device.id)).toBe(false);
        expect(auth.listDevices()).toEqual([]);
    });
    test("a pairing code is 8 Crockford characters and its link is a taskflow:// link", () => {
        const auth = new MobileAuthService({ sessionsFile });
        const origin = "https://studio.tail4c21.ts.net";
        const pair = auth.createPairingCode(`${origin}/`);
        expect(pair.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/);
        expect(pair.url).toBe(formatPairingLink(origin, pair.code));
    });

    test("exchange accepts lower case, spaces and a dash, and still consumes the code once", async () => {
        const auth = new MobileAuthService({ sessionsFile });
        const pair = auth.createPairingCode("https://mac.tail.ts.net");
        const typed = ` ${pair.code.slice(0, 4).toLowerCase()}-${pair.code.slice(4)} `;
        const first = await auth.exchangeCode(typed, "iPhone");
        expect(first.ok).toBe(true);
        expect(await auth.exchangeCode(pair.code, "iPhone")).toEqual({
            ok: false,
            reason: "invalid-code",
        });
    });

    test("the 256-character cap applies to the raw input", async () => {
        const auth = new MobileAuthService({ sessionsFile });
        const pair = auth.createPairingCode("https://mac.tail.ts.net");
        expect(await auth.exchangeCode(`${" ".repeat(300)}${pair.code}`, "iPhone")).toEqual({
            ok: false,
            reason: "invalid-code",
        });
        expect((await auth.exchangeCode(pair.code, "iPhone")).ok).toBe(true);
    });

    describe("sliding token life", () => {
        const t0 = 1_700_000_000_000;

        async function pairedToken(auth: MobileAuthService) {
            const pair = auth.createPairingCode("https://mac.tail.ts.net");
            const res = await auth.exchangeCode(pair.code, "iPhone");
            if (!res.ok) throw new Error("expected ok");
            return res;
        }

        test("each verification renews expiry to 90 days from that moment", async () => {
            let nowMs = t0;
            const auth = new MobileAuthService({ sessionsFile, now: () => nowMs });
            const { token } = await pairedToken(auth);
            for (const days of [80, 160, 240]) {
                nowMs = t0 + days * DAY_MS;
                const verified = auth.verifyBearerToken(token);
                expect(verified).not.toBeNull();
                expect(verified?.expiresAt).toBe(new Date(nowMs + 90 * DAY_MS).toISOString());
            }
            await auth.flush();
        });

        test("an unused token is rejected after 90 days and pruned", async () => {
            let nowMs = t0;
            const auth = new MobileAuthService({ sessionsFile, now: () => nowMs });
            const { token, device } = await pairedToken(auth);
            nowMs = t0 + 90 * DAY_MS + 1;
            expect(auth.verifyBearerToken(token)).toBeNull();
            expect(auth.listDevices()).toEqual([]);
            expect(auth.isSessionActive(device.id)).toBe(false);
            await auth.flush();
        });

        test("the slid expiry is persisted past the throttle interval", async () => {
            let nowMs = t0;
            const auth = new MobileAuthService({ sessionsFile, now: () => nowMs });
            const { token } = await pairedToken(auth);
            nowMs = t0 + 80 * DAY_MS;
            auth.verifyBearerToken(token);
            await auth.flush();
            const file = JSON.parse(await readFile(sessionsFile, "utf-8")) as {
                sessions: { expiresAt: string }[];
            };
            expect(file.sessions[0]?.expiresAt).toBe(new Date(nowMs + 90 * DAY_MS).toISOString());
        });

        test("a busy open socket stays active through touchSession alone", async () => {
            let nowMs = t0;
            const auth = new MobileAuthService({ sessionsFile, now: () => nowMs });
            const { token, device } = await pairedToken(auth);
            expect(auth.verifyBearerToken(token)).not.toBeNull();
            nowMs = t0 + 80 * DAY_MS;
            expect(auth.touchSession(device.id)).toBe(true);
            nowMs = t0 + 160 * DAY_MS;
            expect(auth.touchSession(device.id)).toBe(true);
            await auth.flush();
        });

        test("isSessionActive is a read-only check: passive traffic does not renew", async () => {
            let nowMs = t0;
            const auth = new MobileAuthService({ sessionsFile, now: () => nowMs });
            const { token, device } = await pairedToken(auth);
            expect(auth.verifyBearerToken(token)).not.toBeNull();
            nowMs = t0 + 80 * DAY_MS;
            expect(auth.isSessionActive(device.id)).toBe(true);
            nowMs = t0 + 91 * DAY_MS;
            expect(auth.isSessionActive(device.id)).toBe(false);
            await auth.flush();
        });

        test("a revoked token stays inactive whatever is called", async () => {
            let nowMs = t0;
            const auth = new MobileAuthService({ sessionsFile, now: () => nowMs });
            const { token, device } = await pairedToken(auth);
            await auth.revokeDevice(device.id);
            nowMs = t0 + DAY_MS;
            expect(auth.isSessionActive(device.id)).toBe(false);
            expect(auth.touchSession(device.id)).toBe(false);
            expect(auth.verifyBearerToken(token)).toBeNull();
            expect(auth.isSessionActive(device.id)).toBe(false);
        });
    });

    describe("notifications", () => {
        const TOKEN = "ab".repeat(32);
        const OTHER_TOKEN = "cd".repeat(32);

        function push(token = TOKEN): MobilePushRegisterPayload {
            return {
                registration: { token, bundleId: "com.example.app", environment: "production" },
                alerts: { enabled: true, requests: true, finished: false },
            };
        }

        async function pair(auth: MobileAuthService, name = "iPhone"): Promise<string> {
            const { code } = auth.createPairingCode("https://mac.tail.ts.net");
            const res = await auth.exchangeCode(code, name);
            if (!res.ok) throw new Error("expected ok");
            return res.device.id;
        }

        async function reload(now?: () => number): Promise<MobileAuthService> {
            const auth = new MobileAuthService({ sessionsFile, now });
            await auth.init();
            return auth;
        }

        const tokens = (auth: MobileAuthService) =>
            auth.pushTargets().map((target) => target.registration.token);

        test("a registration is stored, reloaded and replaced", async () => {
            const auth = new MobileAuthService({ sessionsFile });
            const id = await pair(auth);
            expect(auth.pushTargets()).toEqual([]);
            await auth.setPush(id, push());
            const [target] = auth.pushTargets();
            expect(target).toMatchObject({ mobileSessionId: id, deviceName: "iPhone", ...push() });
            expect(target?.groupKey).toMatch(/^[0-9a-f]{64}$/);

            const reloaded = await reload();
            expect(reloaded.pushTargets()).toEqual(auth.pushTargets());
            await reloaded.setPush(id, push(OTHER_TOKEN));
            expect(tokens(await reload())).toEqual([OTHER_TOKEN]);
        });

        test("without a registration the phone is no target", async () => {
            const auth = new MobileAuthService({ sessionsFile });
            const id = await pair(auth);
            await auth.setPush(id, push());
            await auth.setPush(id, { registration: null, alerts: DEFAULT_PHONE_ALERT_SETTINGS });
            expect(auth.pushTargets()).toEqual([]);
            expect((await reload()).pushTargets()).toEqual([]);
        });

        test("an unchanged registration isn't written again, a changed switch is", async () => {
            const auth = new MobileAuthService({ sessionsFile });
            const id = await pair(auth);
            await auth.setPush(id, push());
            await writeFile(sessionsFile, "untouched");
            await auth.setPush(id, push());
            expect(await readFile(sessionsFile, "utf-8")).toBe("untouched");
            await auth.setPush(id, {
                ...push(),
                alerts: { enabled: true, requests: true, finished: true },
            });
            expect((await reload()).pushTargets()[0]?.alerts.finished).toBe(true);
        });

        test("the same phone paired twice is one target", async () => {
            const auth = new MobileAuthService({ sessionsFile });
            const first = await pair(auth);
            const second = await pair(auth);
            await auth.setPush(first, push());
            await auth.setPush(second, push());
            expect(auth.pushTargets().map((target) => target.mobileSessionId)).toEqual([second]);
            const reloaded = await reload();
            expect(reloaded.pushTargets().map((target) => target.mobileSessionId)).toEqual([
                second,
            ]);
        });

        test("revoked and expired pairings are no targets, and asking doesn't extend one", async () => {
            const t0 = 1_700_000_000_000;
            let nowMs = t0;
            const auth = new MobileAuthService({ sessionsFile, now: () => nowMs });
            const revoked = await pair(auth);
            const expiring = await pair(auth);
            await auth.setPush(revoked, push());
            await auth.setPush(expiring, push(OTHER_TOKEN));
            await auth.revokeDevice(revoked);
            expect(tokens(auth)).toEqual([OTHER_TOKEN]);
            nowMs = t0 + 89 * DAY_MS;
            expect(tokens(auth)).toEqual([OTHER_TOKEN]);
            nowMs = t0 + 90 * DAY_MS + 1;
            expect(auth.pushTargets()).toEqual([]);
            await expectRejects(auth.setPush(expiring, push()), "revoked");
            await auth.flush();
        });

        test("a token Apple refuses is dropped, but not the one that replaced it", async () => {
            const auth = new MobileAuthService({ sessionsFile });
            const id = await pair(auth);
            const refused = { ok: false, reason: "bad-token", message: "Unregistered" } as const;
            await auth.setPush(id, push(OTHER_TOKEN));
            await auth.notePushResult(id, { token: TOKEN }, refused);
            expect(tokens(auth)).toEqual([OTHER_TOKEN]);
            await auth.notePushResult(id, { token: OTHER_TOKEN }, refused);
            expect(auth.pushTargets()).toEqual([]);
            expect((await reload()).pushTargets()).toEqual([]);
        });

        test("the last error outlives the registration; only a send that works clears it", async () => {
            const auth = new MobileAuthService({ sessionsFile });
            const id = await pair(auth);
            expect(auth.lastPushError(id)).toBeNull();
            await auth.setPush(id, push());
            const refused = { ok: false, reason: "bad-token", message: "Unregistered" } as const;
            await auth.notePushResult(id, { token: TOKEN }, refused);
            await auth.setPush(id, push(OTHER_TOKEN));
            expect(auth.lastPushError(id)).toBe("Unregistered");

            const reloaded = await reload();
            expect(reloaded.lastPushError(id)).toBe("Unregistered");
            await reloaded.notePushResult(
                id,
                { token: OTHER_TOKEN },
                {
                    ok: false,
                    reason: "failed",
                    message: "Unreachable",
                },
            );
            expect(reloaded.lastPushError(id)).toBe("Unreachable");
            await reloaded.notePushResult(id, { token: OTHER_TOKEN }, { ok: true });
            expect(reloaded.lastPushError(id)).toBeNull();
            expect((await reload()).lastPushError(id)).toBeNull();
        });

        test("a result for a pairing that is gone is ignored", async () => {
            const auth = new MobileAuthService({ sessionsFile });
            await auth.notePushResult("gone", { token: TOKEN }, { ok: true });
            expect(auth.lastPushError("gone")).toBeNull();
        });

        test("a file without the field loads, and a malformed one loses only the field", async () => {
            const auth = new MobileAuthService({ sessionsFile });
            const id = await pair(auth);
            expect((await reload()).isSessionActive(id)).toBe(true);
            const file = JSON.parse(await readFile(sessionsFile, "utf-8")) as {
                sessions: Record<string, unknown>[];
            };
            for (const bad of [
                "text",
                { registration: null },
                { ...push(), registration: { ...push().registration, token: "short" } },
                { ...push(), registration: { ...push().registration, relay: { url: "http://a" } } },
            ]) {
                file.sessions[0].push = bad;
                file.sessions[0].lastPushError = 5;
                await writeFile(sessionsFile, JSON.stringify(file));
                const reloaded = await reload();
                expect(reloaded.isSessionActive(id)).toBe(true);
                expect(reloaded.pushTargets()).toEqual([]);
                expect(reloaded.lastPushError(id)).toBeNull();
            }
        });

        test("the device list says nothing about the registration", async () => {
            const auth = new MobileAuthService({ sessionsFile });
            const id = await pair(auth);
            await auth.setPush(id, push());
            expect(JSON.stringify([auth.listDevices(), auth.getDeviceSummary(id)])).not.toContain(
                TOKEN,
            );
        });

        describe("with access to the relay", () => {
            const REFUSED = {
                ok: false,
                reason: "bad-ticket",
                message: "The relay refused the ticket.",
            } as const;

            function access(ticket: string): PushRelayAccess {
                return {
                    url: "https://relay.example.com",
                    ticket,
                    key: {
                        id: Buffer.alloc(8, 1).toString("base64url"),
                        secret: Buffer.alloc(32, 2).toString("base64url"),
                    },
                };
            }

            function relayed(ticket: string): MobilePushRegisterPayload {
                const { registration, alerts } = push();
                return {
                    registration: registration && { ...registration, relay: access(ticket) },
                    alerts,
                };
            }

            const ticketOf = (auth: MobileAuthService) =>
                auth.pushTargets()[0]?.registration.relay?.ticket;

            test("it is kept through a reload, in a file only the user can read", async () => {
                const auth = new MobileAuthService({ sessionsFile });
                const id = await pair(auth);
                await auth.setPush(id, relayed("one"));
                expect(auth.hasRelayAccess(id)).toBe(true);
                const reloaded = await reload();
                expect(reloaded.pushTargets()).toEqual(auth.pushTargets());
                expect(reloaded.pushTargets()[0]?.registration.relay).toEqual(access("one"));
                if (process.platform !== "win32") {
                    expect((await stat(sessionsFile)).mode & 0o777).toBe(0o600);
                }
            });

            test("a chat's group stays the same with a new ticket and key, and differs by pairing", async () => {
                const auth = new MobileAuthService({ sessionsFile });
                const first = await pair(auth);
                const second = await pair(auth);
                await auth.setPush(first, relayed("one"));
                await auth.setPush(second, push(OTHER_TOKEN));
                const [before, other] = auth.pushTargets().map((target) => target.groupKey);
                await auth.setPush(first, relayed("two"));
                expect(auth.pushTargets()[0]?.groupKey).toBe(before);
                expect(other).not.toBe(before);
            });

            test("a refused ticket is dropped and not taken again, a new one is", async () => {
                const auth = new MobileAuthService({ sessionsFile });
                const id = await pair(auth);
                await auth.setPush(id, relayed("one"));
                await auth.notePushResult(id, { token: TOKEN, ticket: "one" }, REFUSED);
                expect(auth.pushTargets()[0]).toMatchObject(push());
                expect(auth.hasRelayAccess(id)).toBe(false);
                expect(auth.lastPushError(id)).toBe(REFUSED.message);
                await auth.setPush(id, relayed("one"));
                expect(auth.hasRelayAccess(id)).toBe(false);

                const reloaded = await reload();
                await reloaded.setPush(id, relayed("one"));
                expect(reloaded.hasRelayAccess(id)).toBe(false);
                expect(tokens(reloaded)).toEqual([TOKEN]);
                await reloaded.setPush(id, relayed("two"));
                expect(ticketOf(reloaded)).toBe("two");
                expect(ticketOf(await reload())).toBe("two");
                expect(await readFile(sessionsFile, "utf-8")).not.toContain("refusedTicket");
            });

            test("a late result for a replaced ticket changes nothing", async () => {
                const auth = new MobileAuthService({ sessionsFile });
                const id = await pair(auth);
                await auth.setPush(id, relayed("one"));
                await auth.setPush(id, relayed("two"));
                await auth.notePushResult(id, { token: TOKEN, ticket: "one" }, REFUSED);
                expect(ticketOf(auth)).toBe("two");
                expect(auth.lastPushError(id)).toBeNull();
            });

            test("a phone Apple no longer knows is dropped on this route too", async () => {
                const auth = new MobileAuthService({ sessionsFile });
                const id = await pair(auth);
                await auth.setPush(id, relayed("one"));
                const refused = {
                    ok: false,
                    reason: "bad-token",
                    message: "Unregistered",
                } as const;
                await auth.notePushResult(id, { token: TOKEN, ticket: "one" }, refused);
                expect(auth.pushTargets()).toEqual([]);
            });

            test("a save that failed is made up for by the same request", async () => {
                const auth = new MobileAuthService({ sessionsFile });
                const id = await pair(auth);
                await auth.setPush(id, relayed("one"));
                const saved = await readFile(sessionsFile, "utf-8");
                // A folder in its place can't be replaced by a file.
                await rm(sessionsFile);
                await mkdir(sessionsFile);
                await expectRejects(auth.setPush(id, relayed("two")));
                await rm(sessionsFile, { recursive: true });
                await writeFile(sessionsFile, saved);
                await auth.setPush(id, relayed("two"));
                expect(ticketOf(await reload())).toBe("two");
            });

            test("the device list holds neither ticket nor secret", async () => {
                const auth = new MobileAuthService({ sessionsFile });
                const id = await pair(auth);
                await auth.setPush(id, relayed("the-ticket"));
                const listed = JSON.stringify([auth.listDevices(), auth.getDeviceSummary(id)]);
                expect(listed).not.toContain("the-ticket");
                expect(listed).not.toContain(access("").key.secret);
            });
        });
    });
});
