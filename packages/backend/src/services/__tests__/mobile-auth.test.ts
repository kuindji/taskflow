import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { formatPairingLink } from "@taskflow/shared";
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
});
