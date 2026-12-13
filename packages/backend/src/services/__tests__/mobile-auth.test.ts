import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { MobileAuthService } from "../mobile-auth";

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
        expect(pair.url).toBe(`https://mac.tail.ts.net/mobile/pair#code=${pair.code}`);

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
});
