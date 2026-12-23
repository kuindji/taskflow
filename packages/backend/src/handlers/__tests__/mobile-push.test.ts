import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import {
    DEFAULT_PHONE_ALERT_SETTINGS,
    MSG,
    type MobilePushRegisterPayload,
    type PushKeySetPayload,
    type PushKeyStatus,
    type PushRegistration,
    type PushTestResponse,
} from "@taskflow/shared";
import { expectRejects } from "../../../tests/expect-rejects";
import { MobileAuthService } from "../../services/mobile-auth";
import type { TailscaleServeService } from "../../services/tailscale-serve";
import { Router, type ClientContext } from "../../ws/router";
import { registerMobileHandlers } from "../mobile";

const DESKTOP: ClientContext = { clientId: "desktop", principal: "local" };
const REGISTRATION: PushRegistration = {
    token: "ab".repeat(32),
    bundleId: "com.example.app",
    environment: "development",
};
const PAYLOAD: MobilePushRegisterPayload = {
    registration: REGISTRATION,
    alerts: { enabled: true, requests: true, finished: false },
};

describe("mobile push handlers", () => {
    let tempDir: string;
    let auth: MobileAuthService;
    let router: Router;
    let keyStatus: PushKeyStatus;
    let stored: PushKeySetPayload[];
    let storeError: Error | null;
    let keyChanges: number;
    let sendTest: () => Promise<PushTestResponse>;
    let phone: ClientContext & { mobileSessionId: string };

    beforeEach(async () => {
        tempDir = await mkdtemp(join(tmpdir(), "taskflow-mobile-push-"));
        auth = new MobileAuthService({ sessionsFile: join(tempDir, "sessions.json") });
        phone = await pairedPhone();
        keyStatus = { state: "none" };
        stored = [];
        storeError = null;
        keyChanges = 0;
        sendTest = () => Promise.resolve({ results: [] });
        router = new Router();
        registerMobileHandlers({
            router,
            tailscaleServe: {} as TailscaleServeService,
            mobileAuth: auth,
            connectedMobileSessionIds: () => new Set(),
            pushKeys: {
                status: () => Promise.resolve(keyStatus),
                read: () => Promise.resolve(null),
                set: async (key) => {
                    if (storeError) throw storeError;
                    stored.push(key);
                    keyStatus = { state: "set", keyId: key.keyId, teamId: key.teamId };
                },
                remove: async () => {
                    if (storeError) throw storeError;
                    keyStatus = { state: "none" };
                },
            },
            apnsClient: { keyChanged: () => (keyChanges += 1) },
            pushNotifier: { sendTest: () => sendTest() },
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
                    registration: REGISTRATION,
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

        const registration = REGISTRATION;
        const { alerts } = PAYLOAD;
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

    describe("the desktop's push key", () => {
        const KEY: PushKeySetPayload = {
            p8: "-----BEGIN PRIVATE KEY-----",
            keyId: "ABC1234567",
            teamId: "9SX8S58CA8",
        };
        const SET: PushKeyStatus = { state: "set", keyId: KEY.keyId, teamId: KEY.teamId };
        const ask = (type: string, payload: unknown = {}) => router.handle(type, payload, DESKTOP);

        test("is set, shown without the key itself, and removed", async () => {
            expect(await ask(MSG.PUSH_KEY_STATUS)).toEqual({ state: "none" });
            expect(keyChanges).toBe(0);
            const answers = [await ask(MSG.PUSH_KEY_SET, KEY), await ask(MSG.PUSH_KEY_STATUS)];
            expect(answers).toEqual([SET, SET]);
            expect(JSON.stringify(answers)).not.toContain("PRIVATE KEY");
            expect(stored).toEqual([KEY]);
            expect(keyChanges).toBe(1);
            expect(await ask(MSG.PUSH_KEY_REMOVE)).toEqual({ state: "none" });
            expect(keyChanges).toBe(2);
        });

        test("shows why it couldn't be saved or removed, and drops what Apple was told", async () => {
            storeError = new Error("Couldn't save the push key in the Keychain.");
            await expectRejects(ask(MSG.PUSH_KEY_SET, KEY), "Couldn't save the push key");
            await expectRejects(ask(MSG.PUSH_KEY_REMOVE), "Couldn't save the push key");
            expect(keyChanges).toBe(2);
        });

        test.each<[string, unknown]>([
            ["nothing", undefined],
            ["no file", { keyId: KEY.keyId, teamId: KEY.teamId }],
            ["a file that isn't text", { ...KEY, p8: { text: "x" } }],
            ["no key ID", { ...KEY, keyId: 5 }],
            ["no team ID", { ...KEY, teamId: null }],
        ])("isn't set with %s", async (_name, payload) => {
            await expectRejects(
                ask(MSG.PUSH_KEY_SET, payload),
                "A push key needs its file, key ID and team ID",
            );
            expect(stored).toEqual([]);
        });

        test("is tested", async () => {
            const response = { results: [{ deviceName: "iPhone", ok: true, message: null }] };
            sendTest = () => Promise.resolve(response);
            expect(await ask(MSG.PUSH_TEST)).toEqual(response);
            sendTest = () => Promise.reject(new Error("Add a push key first"));
            await expectRejects(ask(MSG.PUSH_TEST), "Add a push key first");
        });

        test("is none of a phone's business", async () => {
            for (const type of [
                MSG.PUSH_KEY_STATUS,
                MSG.PUSH_KEY_SET,
                MSG.PUSH_KEY_REMOVE,
                MSG.PUSH_TEST,
            ]) {
                await expectRejects(router.handle(type, KEY, phone), "local desktop session");
            }
            expect(stored).toEqual([]);
            expect(keyChanges).toBe(0);
        });
    });
});
