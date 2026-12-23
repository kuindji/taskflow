import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import {
    DEFAULT_PHONE_ALERT_SETTINGS,
    MSG,
    type MobilePushRegisterPayload,
    type PushKeyStatus,
} from "@taskflow/shared";
import { expectRejects } from "../../../tests/expect-rejects";
import { MobileAuthService } from "../../services/mobile-auth";
import type { TailscaleServeService } from "../../services/tailscale-serve";
import { Router, type ClientContext } from "../../ws/router";
import { registerMobileHandlers } from "../mobile";

const DESKTOP: ClientContext = { clientId: "desktop", principal: "local" };
const PAYLOAD: MobilePushRegisterPayload = {
    registration: {
        token: "ab".repeat(32),
        bundleId: "com.example.app",
        environment: "development",
    },
    alerts: { enabled: true, requests: true, finished: false },
};

describe("mobile push handlers", () => {
    let tempDir: string;
    let auth: MobileAuthService;
    let router: Router;
    let keyStatus: PushKeyStatus;
    let phone: ClientContext & { mobileSessionId: string };

    beforeEach(async () => {
        tempDir = await mkdtemp(join(tmpdir(), "taskflow-mobile-push-"));
        auth = new MobileAuthService({ sessionsFile: join(tempDir, "sessions.json") });
        phone = await pairedPhone();
        keyStatus = { state: "none" };
        router = new Router();
        registerMobileHandlers({
            router,
            tailscaleServe: {} as TailscaleServeService,
            mobileAuth: auth,
            connectedMobileSessionIds: () => new Set(),
            pushKeys: { status: () => Promise.resolve(keyStatus) },
        });
    });

    afterEach(async () => {
        await rm(tempDir, { recursive: true, force: true });
    });

    async function pairedPhone() {
        const { code } = auth.createPairingCode("https://mac.tail.ts.net");
        const res = await auth.exchangeCode(code, "iPhone");
        if (!res.ok) throw new Error("expected ok");
        return { clientId: "phone", principal: "mobile" as const, mobileSessionId: res.device.id };
    }

    describe("a phone registers", () => {
        const register = (payload: unknown, ctx: ClientContext = phone) =>
            router.handle(MSG.MOBILE_PUSH_REGISTER, payload, ctx);

        test("for its own pairing, whatever the payload says", async () => {
            const other = await pairedPhone();
            await register({ ...PAYLOAD, mobileSessionId: other.mobileSessionId });
            expect(auth.pushTargets()).toEqual([
                {
                    mobileSessionId: phone.mobileSessionId,
                    deviceName: "iPhone",
                    registration: { ...PAYLOAD.registration! },
                    alerts: PAYLOAD.alerts,
                },
            ]);
        });

        test("without permission, with its switches only", async () => {
            await register(PAYLOAD);
            await register({ registration: null, alerts: DEFAULT_PHONE_ALERT_SETTINGS });
            expect(auth.pushTargets()).toEqual([]);
        });

        test("and hears whether there is a key and what went wrong last", async () => {
            expect(await register(PAYLOAD)).toEqual({ key: "missing", lastError: null });
            keyStatus = { state: "set", keyId: "ABC1234567", teamId: "9SX8S58CA8" };
            await auth.notePushResult(phone.mobileSessionId, "ab".repeat(32), {
                ok: false,
                reason: "failed",
                message: "Unreachable",
            });
            expect(await register(PAYLOAD)).toEqual({ key: "set", lastError: "Unreachable" });
        });

        test("and hears that the key can't be read rather than that there is none", async () => {
            keyStatus = { state: "error", message: "Keychain locked" };
            expect(await register(PAYLOAD)).toEqual({ key: "set", lastError: "Keychain locked" });
            keyStatus = { state: "unsupported" };
            expect(await register(PAYLOAD)).toEqual({ key: "missing", lastError: null });
        });

        const { registration, alerts } = PAYLOAD;
        test.each<[string, unknown]>([
            ["nothing", undefined],
            ["no registration", { alerts }],
            ["no switches", { registration }],
            ["a short token", { alerts, registration: { ...registration, token: "ab" } }],
            ["a long token", { alerts, registration: { ...registration, token: "a".repeat(201) } }],
            [
                "other characters",
                { alerts, registration: { ...registration, token: "z".repeat(64) } },
            ],
            [
                "a trailing line",
                { alerts, registration: { ...registration, token: `${"a".repeat(64)}\n` } },
            ],
            ["no bundle ID", { alerts, registration: { ...registration, bundleId: "" } }],
            [
                "a header in the bundle ID",
                { alerts, registration: { ...registration, bundleId: "a\r\nb: c" } },
            ],
            [
                "another environment",
                { alerts, registration: { ...registration, environment: "beta" } },
            ],
            ["a switch that is text", { registration, alerts: { ...alerts, enabled: "yes" } }],
            ["a missing switch", { registration, alerts: { enabled: true, requests: true } }],
        ])("not with %s", async (_name, payload) => {
            await expectRejects(register(payload), "Invalid notification settings");
            expect(auth.pushTargets()).toEqual([]);
        });

        test("only as a phone", async () => {
            await expectRejects(register(PAYLOAD, DESKTOP), "Only a paired phone can register");
            await expectRejects(
                register(PAYLOAD, { clientId: "phone", principal: "mobile" }),
                "Only a paired phone can register",
            );
        });
    });
});
