import { describe, expect, test } from "bun:test";
import type {
    MobilePushRegisterPayload,
    MobilePushRegisterResponse,
    PhoneAlertSettings,
    PushRegistration,
} from "@taskflow/shared";

import type { PushPermission } from "../native/push";
import { createPushSync, pushStatusLine, TOKEN_WAIT_MS, type PushStatus } from "./push-sync";

const ON: PhoneAlertSettings = { enabled: true, requests: true, finished: false };
const OFF: PhoneAlertSettings = { ...ON, enabled: false };
const PHONE: PushRegistration = {
    token: "aa",
    bundleId: "com.bearingkind.taskflow.dev",
    environment: "development",
};
const READY: MobilePushRegisterResponse = { key: "set", lastError: null };

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

interface Sent {
    machine: string;
    payload: MobilePushRegisterPayload;
    answer: (response: MobilePushRegisterResponse) => void;
    fail: (error: Error) => void;
}

function setup(
    initial: {
        settings?: PhoneAlertSettings;
        permission?: PushPermission;
        connected?: boolean;
        /** What iOS answers when asked. */
        answer?: PushPermission;
        /** Requests wait for the test instead of getting `READY`. */
        manual?: boolean;
    } = {},
) {
    const world = {
        settings: initial.settings ?? ON,
        loaded: true,
        permission: initial.permission ?? "granted",
        anyChatOn: false,
        active: true,
        response: READY,
        connection: initial.connected === false ? null : { machine: "a", epoch: 1 },
        read: (): Promise<PushRegistration> => Promise.resolve(PHONE),
    };
    const sent: Sent[] = [];
    const timers: { run: () => void; delayMs: number; cancelled: boolean }[] = [];
    let asked = 0;
    let reads = 0;
    let tokenListener: (token: string) => void = () => {};
    const sync = createPushSync({
        permission: () => Promise.resolve(world.permission),
        askPermission: () => {
            asked += 1;
            world.permission = initial.answer ?? "granted";
            return Promise.resolve(world.permission);
        },
        readRegistration: () => {
            reads += 1;
            return world.read();
        },
        onTokenChange: (run) => {
            tokenListener = run;
            return () => {
                tokenListener = () => {};
            };
        },
        settings: { get: () => world.settings, isLoaded: () => world.loaded },
        anyChatOn: () => world.anyChatOn,
        isActive: () => world.active,
        connection: () => {
            const { connection } = world;
            if (!connection) return null;
            return {
                isCurrent: () => world.connection === connection,
                send: (payload) =>
                    new Promise((resolve, reject) => {
                        const { machine } = connection;
                        sent.push({ machine, payload, answer: resolve, fail: reject });
                        if (!initial.manual) resolve(world.response);
                    }),
            };
        },
        schedule: (run, delayMs) => {
            const timer = { run, delayMs, cancelled: false };
            timers.push(timer);
            return () => {
                timer.cancelled = true;
            };
        },
    });
    return {
        world,
        sent,
        sync,
        timers,
        asked: () => asked,
        reads: () => reads,
        newToken: (token: string) => tokenListener(token),
        async run() {
            sync.sync();
            await settle();
        },
        payloads: () => sent.map(({ payload }) => payload),
    };
}

describe("registering", () => {
    test("the first connection sends the token and the switches", async () => {
        const t = setup();
        await t.run();
        expect(t.payloads()).toEqual([{ registration: PHONE, alerts: ON }]);
        expect(t.sync.getStatus()).toBe("ready");
    });

    test("a reconnect sends again without reading the token again", async () => {
        const t = setup();
        await t.run();
        t.world.connection = null;
        await t.run();
        expect(t.sync.getStatus()).toBe("checking");
        t.world.connection = { machine: "a", epoch: 2 };
        await t.run();
        expect(t.sent).toHaveLength(2);
        expect(t.reads()).toBe(1);
        expect(t.sync.getStatus()).toBe("ready");
    });

    test("nothing is sent before the switches are loaded", async () => {
        const t = setup({ permission: "undetermined" });
        t.world.loaded = false;
        await t.run();
        expect(t.sent).toHaveLength(0);
        expect(t.asked()).toBe(0);
    });

    test("the answer of a machine left meanwhile is dropped", async () => {
        const t = setup({ manual: true });
        await t.run();
        t.world.connection = { machine: "b", epoch: 2 };
        t.sync.sync();
        t.sent[0]?.answer({ key: "missing", lastError: null });
        await settle();
        expect(t.sync.getStatus()).toBe("checking");
        expect(t.sent[1]?.machine).toBe("b");
        t.sent[1]?.answer(READY);
        await settle();
        expect(t.sync.getStatus()).toBe("ready");
    });

    test("a machine left while iOS is asked gets nothing", async () => {
        const t = setup();
        let give: (registration: PushRegistration) => void = () => {};
        t.world.read = () => new Promise((resolve) => (give = resolve));
        await t.run();
        t.world.connection = { machine: "b", epoch: 2 };
        t.sync.sync();
        give(PHONE);
        await settle();
        expect(t.sent.map(({ machine }) => machine)).toEqual(["b"]);
    });

    test("quick flips of a switch end with the last state sent", async () => {
        const t = setup({ manual: true });
        await t.run();
        for (const settings of [OFF, ON, OFF]) {
            t.world.settings = settings;
            t.sync.sync();
        }
        t.sent[0]?.answer(READY);
        await settle();
        t.sent[1]?.answer(READY);
        await settle();
        expect(t.sent).toHaveLength(2);
        expect(t.sent[1]?.payload.alerts).toEqual(OFF);
        expect(t.sync.getStatus()).toBe("off");
    });

    test("with everything off the machine still hears it, and iOS isn't asked", async () => {
        const t = setup({ settings: OFF, permission: "undetermined" });
        await t.run();
        expect(t.payloads()).toEqual([{ registration: null, alerts: OFF }]);
        expect(t.asked()).toBe(0);
        expect(t.sync.getStatus()).toBe("off");
    });

    test("a failed request is tried again at the next chance", async () => {
        const t = setup({ manual: true });
        await t.run();
        t.sent[0]?.fail(new Error("Request timed out"));
        await settle();
        expect(t.sync.getStatus()).toBe("checking");
        t.sync.sync();
        await settle();
        t.sent[1]?.answer(READY);
        await settle();
        expect(t.sync.getStatus()).toBe("ready");
    });

    test("nothing happens after dispose", async () => {
        const t = setup({ manual: true });
        await t.run();
        t.sync.dispose();
        t.sent[0]?.answer(READY);
        t.newToken("bb");
        await t.run();
        expect(t.sent).toHaveLength(1);
        expect(t.sync.getStatus()).toBe("checking");
    });
});

describe("permission", () => {
    test("asks when notifications are on, and registers after a yes", async () => {
        const t = setup({ permission: "undetermined" });
        await t.run();
        expect(t.asked()).toBe(1);
        expect(t.payloads()).toEqual([{ registration: PHONE, alerts: ON }]);
    });

    test("a chat set to On from the desktop asks too", async () => {
        const t = setup({ settings: OFF, permission: "undetermined" });
        await t.run();
        expect(t.asked()).toBe(0);
        t.world.anyChatOn = true;
        await t.run();
        expect(t.asked()).toBe(1);
        expect(t.sent.at(-1)?.payload).toEqual({ registration: PHONE, alerts: OFF });
        expect(t.sync.getStatus()).toBe("ready");
    });

    test("denied: no registration, and the status says so", async () => {
        const t = setup({ permission: "denied" });
        await t.run();
        expect(t.asked()).toBe(0);
        expect(t.reads()).toBe(0);
        expect(t.payloads()).toEqual([{ registration: null, alerts: ON }]);
        expect(t.sync.getStatus()).toBe("denied");
    });

    test("asks once per run, also when iOS keeps the answer open", async () => {
        const t = setup({ permission: "undetermined", answer: "undetermined" });
        await t.run();
        await t.run();
        expect(t.asked()).toBe(1);
        expect(t.sync.getStatus()).toBe("checking");
    });

    test("waits with the question until the app is active", async () => {
        const t = setup({ permission: "undetermined" });
        t.world.active = false;
        await t.run();
        expect(t.asked()).toBe(0);
        t.world.active = true;
        await t.run();
        expect(t.asked()).toBe(1);
    });

    test("asks without a connection", async () => {
        const t = setup({ permission: "undetermined", connected: false });
        await t.run();
        expect(t.asked()).toBe(1);
        expect(t.sent).toHaveLength(0);
    });

    test("allowed later in iOS Settings", async () => {
        const t = setup({ permission: "denied" });
        await t.run();
        t.world.permission = "granted";
        await t.run();
        expect(t.sent.at(-1)?.payload.registration).toEqual(PHONE);
        expect(t.sync.getStatus()).toBe("ready");
    });
});

describe("the machine's answer", () => {
    test("no key", async () => {
        const t = setup();
        t.world.response = { key: "missing", lastError: null };
        await t.run();
        expect(t.sync.getStatus()).toBe("no-key");
    });

    test("the last notification failed", async () => {
        const t = setup();
        t.world.response = { key: "set", lastError: "Apple refused the key." };
        await t.run();
        const status = t.sync.getStatus();
        expect(status).toEqual({ error: "Apple refused the key." });
        await t.run();
        expect(t.sync.getStatus()).toBe(status);
    });

    test("an older Taskflow", async () => {
        const t = setup({ manual: true });
        await t.run();
        t.sent[0]?.fail(
            new Error('Message type "mobile:push-register" is not permitted for mobile'),
        );
        await settle();
        expect(t.sync.getStatus()).toBe("old-machine");
    });

    test("listeners hear a change, and only a change", async () => {
        const t = setup();
        const heard: unknown[] = [];
        t.sync.subscribe(() => heard.push(t.sync.getStatus()));
        await t.run();
        await t.run();
        expect(heard).toEqual(["checking", "ready"]);
    });
});

describe("the token", () => {
    test("without one the device is unavailable, and the next connection registers", async () => {
        const t = setup();
        t.world.read = () => Promise.reject(new Error("no token"));
        await t.run();
        expect(t.sync.getStatus()).toBe("unavailable");
        expect(t.payloads()).toEqual([{ registration: null, alerts: ON }]);
        t.world.read = () => Promise.resolve(PHONE);
        t.world.connection = { machine: "a", epoch: 2 };
        await t.run();
        expect(t.sent.at(-1)?.payload.registration).toEqual(PHONE);
        expect(t.sync.getStatus()).toBe("ready");
    });

    test("a listener that fires during the read causes one registration", async () => {
        const t = setup();
        t.world.read = () => {
            t.newToken(PHONE.token);
            return Promise.resolve(PHONE);
        };
        await t.run();
        t.newToken(PHONE.token);
        await settle();
        expect(t.reads()).toBe(1);
        expect(t.sent).toHaveLength(1);
    });

    test("a new token is registered without reading", async () => {
        const t = setup();
        await t.run();
        t.newToken("bb");
        await settle();
        expect(t.reads()).toBe(1);
        expect(t.sent.at(-1)?.payload.registration).toEqual({ ...PHONE, token: "bb" });
    });

    test("a read iOS leaves open doesn't hold the rest, and counts when it ends", async () => {
        const t = setup();
        let give: (registration: PushRegistration) => void = () => {};
        t.world.read = () => new Promise((resolve) => (give = resolve));
        await t.run();
        expect(t.sent).toHaveLength(0);
        const wait = t.timers.at(-1);
        expect(wait?.delayMs).toBe(TOKEN_WAIT_MS);
        wait?.run();
        await settle();
        expect(t.sync.getStatus()).toBe("unavailable");
        // Later changes don't wait for it again.
        t.world.settings = { ...ON, finished: true };
        await t.run();
        expect(t.payloads().at(-1)).toEqual({ registration: null, alerts: t.world.settings });
        give(PHONE);
        await settle();
        expect(t.reads()).toBe(1);
        expect(t.sent.at(-1)?.payload.registration).toEqual(PHONE);
        expect(t.sync.getStatus()).toBe("ready");
    });
});

describe("the line in Settings", () => {
    test.each<[PushStatus, string | null]>([
        ["off", null],
        ["checking", null],
        ["ready", "Notifications also arrive while the app is closed."],
        [
            "no-key",
            "Only while the app is open. To get them when it's closed, add a push key on studio: Settings → Mobile Access.",
        ],
        ["denied", "Notifications are turned off for Taskflow in iOS Settings."],
        ["old-machine", "Update Taskflow on studio to get notifications while the app is closed."],
        ["unavailable", "This device can't receive notifications while the app is closed."],
        [{ error: "Apple said no." }, "The last notification wasn't sent. Apple said no."],
    ])("%p", (status, line) => {
        expect(pushStatusLine(status, "studio")).toBe(line);
    });
});
