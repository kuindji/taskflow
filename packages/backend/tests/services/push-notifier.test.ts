import { afterEach, beforeEach, describe, expect, spyOn, test, type Mock } from "bun:test";
import type {
    ChatNotifications,
    PhoneAlertSettings,
    Project,
    SessionOwnerRef,
    SessionRef,
    Task,
} from "@taskflow/shared";
import type { PushSendResult, PushTarget } from "../../src/services/mobile-auth";
import type { ApnsMessage, ApnsResult } from "../../src/services/push/apns-client";
import type { PushKey } from "../../src/services/push/push-key-store";
import { createPushNotifier, type PushNotifier } from "../../src/services/push/push-notifier";
import { expectRejects } from "../expect-rejects";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const KEY: PushKey = { p8: "secret", keyId: "ABC1234567", teamId: "9SX8S58CA8" };
const OFF: PhoneAlertSettings = { enabled: false, requests: true, finished: false };
const ON: PhoneAlertSettings = { enabled: true, requests: true, finished: true };
const UNREACHABLE: ApnsResult = {
    ok: false,
    reason: "failed",
    message: "Unreachable",
    retryAfterMs: 2_000,
};

/** Lets everything that doesn't wait for the clock finish. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

interface Chat {
    owner: SessionOwnerRef;
    notifications?: ChatNotifications;
    requests: Set<string>;
    /** Its requests get buttons. */
    answerable?: boolean;
    outcome: string | null;
    visible: boolean;
}

describe("push notifier", () => {
    let now: number;
    let timers: Array<{ at: number; run: () => void }>;
    let chats: Map<string, Chat>;
    let tasks: Map<string, Task>;
    let phones: PushTarget[];
    let mobileEnabled: boolean;
    let key: PushKey | null;
    let readKey: () => Promise<PushKey | null>;
    let keyReads: number;
    let chatReads: number;
    let sent: ApnsMessage[];
    let answer: (message: ApnsMessage) => ApnsResult | Promise<ApnsResult>;
    /** What happens while the connection opens. */
    let connecting: () => void;
    let noted: Array<{ phone: string; token: string; result: PushSendResult }>;
    let warn: Mock<typeof console.warn>;
    let notifier: PushNotifier;

    async function advance(ms: number): Promise<void> {
        const until = now + ms;
        await settle();
        for (;;) {
            const next = timers.filter((t) => t.at <= until).sort((a, b) => a.at - b.at)[0];
            if (!next) break;
            timers.splice(timers.indexOf(next), 1);
            // Late when the test moved the clock, as after a sleep.
            now = Math.max(now, next.at);
            next.run();
            await settle();
        }
        now = until;
    }

    function phone(id: string, alerts: PhoneAlertSettings): PushTarget {
        const target: PushTarget = {
            mobileSessionId: id,
            deviceName: `Phone ${id}`,
            registration: {
                token: `token-${id}`,
                bundleId: "com.example.app",
                environment: "development",
            },
            alerts,
            groupKey: `group-${id}`,
        };
        phones.push(target);
        return target;
    }

    function task(id: string, values: Partial<Task> = {}): void {
        tasks.set(id, {
            id,
            projectId: "p1",
            title: `Task ${id}`,
            description: "",
            notes: "",
            worktree: { enabled: false, path: null, branch: null, pr: null },
            sessions: [],
            attributes: [],
            createdAt: "2026-12-23T10:00:00.000Z",
            status: "active",
            archivedAt: null,
            pinned: false,
            ...values,
        });
    }

    function chat(
        id: string,
        notifications?: ChatNotifications,
        owner: SessionOwnerRef = { taskId: "t1" },
    ): Chat {
        const value: Chat = {
            owner,
            notifications,
            requests: new Set(),
            outcome: null,
            visible: true,
        };
        chats.set(id, value);
        return value;
    }

    function ask(sessionId: string, requestId = "r1"): void {
        chats.get(sessionId)?.requests.add(requestId);
        notifier.requestOpened(sessionId, { requestId, kind: "approval" });
    }

    function finish(sessionId: string, outcome = "o1"): void {
        const target = chats.get(sessionId);
        if (target) target.outcome = outcome;
        notifier.outcomeUnseen(sessionId, outcome);
    }

    const sentTo = () => sent.map((message) => `${message.collapseId}>${message.token}`);

    beforeEach(() => {
        now = 1_800_000_000_000;
        timers = [];
        chats = new Map();
        tasks = new Map();
        phones = [];
        mobileEnabled = true;
        key = KEY;
        readKey = () => Promise.resolve(key);
        keyReads = chatReads = 0;
        sent = [];
        answer = () => ({ ok: true });
        connecting = () => {};
        noted = [];
        warn = spyOn(console, "warn").mockImplementation(() => {});
        task("t1");
        notifier = createPushNotifier({
            keyStore: {
                read: () => {
                    keyReads += 1;
                    return readKey();
                },
            },
            client: {
                async send(_key, message, mayStart) {
                    await Promise.resolve();
                    connecting();
                    if (!mayStart()) return { ok: false, reason: "not-wanted" };
                    sent.push(message);
                    return answer(message);
                },
            },
            auth: {
                pushTargets: () => [...phones],
                notePushResult: (mobileSessionId, { token }, result) => {
                    noted.push({ phone: mobileSessionId, token, result });
                    return Promise.resolve();
                },
            },
            isMobileEnabled: () => mobileEnabled,
            isVisibleToMobile: (id) => chats.get(id)?.visible ?? false,
            findSession: (id) => {
                chatReads += 1;
                const found = chats.get(id);
                if (!found) return Promise.resolve(null);
                const session: SessionRef = {
                    id,
                    type: "claude",
                    mode: "sdk",
                    label: "Secret label",
                    createdAt: "2026-12-23T10:00:00.000Z",
                    instance: "main",
                    notifications: found.notifications,
                };
                return Promise.resolve({ session, owner: found.owner });
            },
            taskStore: {
                getTask: (id) => Promise.resolve(tasks.get(id) ?? null),
                getProject: (id) =>
                    Promise.resolve(id === "p1" ? ({ id, name: "Project one" } as Project) : null),
            },
            chats: {
                hasPendingRequest: (id, requestId) =>
                    chats.get(id)?.requests.has(requestId) ?? false,
                isAnswerableByButton: (id, requestId) => {
                    const found = chats.get(id);
                    return Boolean(found?.answerable && found.requests.has(requestId));
                },
                isWaitingUnseen: (id, outcome) => {
                    const found = chats.get(id);
                    return found?.outcome === outcome && found.requests.size === 0;
                },
            },
            schedule: (run, delayMs) => {
                const timer = { at: now + delayMs, run };
                timers.push(timer);
                return () => {
                    timers = timers.filter((other) => other !== timer);
                };
            },
            now: () => now,
        });
    });

    afterEach(() => {
        notifier.dispose();
        warn.mockRestore();
    });

    describe("which chats and phones", () => {
        test("everything off, one chat and the one it started on", async () => {
            phone("a", OFF);
            chat("on", "on");
            chat("chained", "on");
            chat("default");
            for (const id of ["on", "chained", "default"]) ask(id);
            await advance(2_000);
            expect(sentTo()).toEqual(["on>token-a", "chained>token-a"]);
        });

        test("only a request that can be answered by button is sent as one", async () => {
            phone("a", ON);
            chat("command").answerable = true;
            chat("question");
            chat("done").answerable = true;
            ask("command");
            ask("question");
            finish("done");
            await advance(5_000);
            await notifier.sendTest();
            expect(sent.map((message) => Boolean(message.answerable))).toEqual([
                true,
                false,
                false,
                false,
            ]);
        });

        test("a chat that is off beats a phone that is on", async () => {
            phone("a", ON);
            chat("off", "off");
            chat("default");
            ask("off");
            ask("default");
            finish("off");
            await advance(5_000);
            expect(sentTo()).toEqual(["default>token-a"]);
        });

        test("each phone by its own switches", async () => {
            phone("a", { ...ON, finished: false });
            phone("b", { ...ON, requests: false });
            chat("s1");
            chat("s2");
            ask("s1");
            finish("s2");
            await advance(5_000);
            expect(sentTo()).toEqual(["s1>token-a", "s2>token-b"]);
        });

        test("top-level tasks, projects and the master workspace only", async () => {
            phone("a", ON);
            task("sub", { parentId: "t1" });
            task("archived", { status: "archived" });
            chat("in-sub", undefined, { taskId: "sub" });
            chat("in-archived", undefined, { taskId: "archived" });
            chat("in-gone", undefined, { taskId: "gone" });
            chat("in-master", undefined, { master: true });
            chat("in-project", undefined, { projectId: "p1" });
            for (const id of chats.keys()) ask(id);
            await advance(2_000);
            expect(sentTo()).toEqual(["in-master>token-a", "in-project>token-a"]);
            expect(sent.map((message) => message.text)).toEqual([
                "Claude needs approval in Master Workspace",
                "Claude needs approval in Project one",
            ]);
        });

        test("nothing while Mobile Access is off", async () => {
            phone("a", ON);
            chat("s1");
            mobileEnabled = false;
            ask("s1");
            await advance(2_000);
            expect(sent).toEqual([]);
            expect(keyReads).toBe(0);
        });

        test("nothing for a chat phones may not see, such as when its owner is being removed", async () => {
            phone("a", ON);
            chat("s1").visible = false;
            ask("s1");
            await advance(2_000);
            expect(sent).toEqual([]);
        });

        test("without a phone it reads neither the key nor the chat", async () => {
            chat("s1");
            ask("s1");
            await advance(2_000);
            expect([keyReads, chatReads]).toEqual([0, 0]);
        });

        test("without a key it doesn't read the chat", async () => {
            phone("a", ON);
            chat("s1");
            key = null;
            ask("s1");
            await advance(2_000);
            expect([keyReads, chatReads]).toEqual([1, 0]);
            expect(noted).toEqual([]);
        });
    });

    describe("what is sent", () => {
        test("a request", async () => {
            phone("a", ON);
            chat("s1");
            ask("s1", "r7");
            const openedAt = now;
            await advance(2_000);
            expect(sent).toEqual([
                {
                    token: "token-a",
                    bundleId: "com.example.app",
                    environment: "development",
                    text: "Claude needs approval in Task t1",
                    collapseId: "s1",
                    answerable: false,
                    data: { device: "a", sessionId: "s1", requestId: "r7" },
                    expiresAt: openedAt + HOUR,
                },
            ]);
            expect(noted).toEqual([{ phone: "a", token: "token-a", result: { ok: true } }]);
        });

        test("a finished turn", async () => {
            phone("a", ON);
            chat("s1");
            finish("s1", "o7");
            await advance(5_000);
            expect(sent[0]).toMatchObject({
                text: "Claude is waiting for you in Task t1",
                data: { device: "a", sessionId: "s1", outcome: "o7" },
            });
        });

        test("never an untitled task's description", async () => {
            phone("a", ON);
            task("t1", { title: " ", description: "The secret prompt" });
            chat("s1");
            ask("s1");
            await advance(2_000);
            expect(sent[0]?.text).toBe("Claude needs approval in an untitled task");
            expect(JSON.stringify(sent)).not.toContain("ecret");
        });
    });

    describe("what stops it", () => {
        beforeEach(() => {
            phone("a", ON);
            chat("s1");
        });

        test("an answer within 2 seconds", async () => {
            ask("s1");
            await advance(1_900);
            chats.get("s1")?.requests.clear();
            await advance(HOUR);
            expect(sent).toEqual([]);
        });

        test("a look at the chat within 5 seconds", async () => {
            finish("s1");
            await advance(4_900);
            expect(sent).toEqual([]);
            chats.get("s1")!.outcome = null;
            await advance(HOUR);
            expect(sent).toEqual([]);
        });

        test("the chat closing", async () => {
            ask("s1");
            finish("s1");
            await advance(1_000);
            chats.delete("s1");
            await advance(HOUR);
            expect(sent).toEqual([]);
            expect(warn).not.toHaveBeenCalled();
        });

        test("a switch changed while it waits, on the phone or the chat", async () => {
            chat("s2");
            ask("s1");
            await advance(1_000);
            phones[0].alerts = OFF;
            chats.get("s2")!.notifications = "on";
            ask("s2");
            await advance(HOUR);
            expect(sentTo()).toEqual(["s2>token-a"]);
        });

        test.each<[string, () => void]>([
            ["the pairing revoked", () => (phones = [])],
            ["the request answered", () => chats.get("s1")?.requests.clear()],
            ["Mobile Access switched off", () => (mobileEnabled = false)],
            [
                "a new token",
                () => (phones[0].registration = { ...phones[0].registration, token: "new" }),
            ],
        ])("%s while the key is read or the connection opens", async (_name, change) => {
            const reading = Promise.withResolvers<PushKey | null>();
            readKey = () => reading.promise;
            const before = phones[0].registration;
            ask("s1");
            await advance(2_000);
            connecting = change;
            reading.resolve(KEY);
            await settle();
            expect(sent).toEqual([]);
            expect(noted).toEqual([]);
            expect(warn).not.toHaveBeenCalled();
            expect(before.token).toBe("token-a");
        });

        test("being disposed, also while a retry waits", async () => {
            answer = () => UNREACHABLE;
            ask("s1");
            await advance(2_000);
            expect(sent).toHaveLength(1);
            ask("s1", "r2");
            notifier.dispose();
            expect(timers).toEqual([]);
            ask("s1", "r3");
            await advance(HOUR);
            expect(sent).toHaveLength(1);
        });
    });

    describe("an outcome is sent to a phone once", () => {
        beforeEach(() => {
            phone("a", ON);
            chat("s1");
        });

        test("when it is reported twice", async () => {
            finish("s1");
            await advance(1_000);
            finish("s1");
            await advance(10_000);
            finish("s1");
            await advance(10_000);
            expect(sent).toHaveLength(1);
            finish("s1", "o2");
            await advance(5_000);
            expect(sent).toHaveLength(2);
        });

        test("when its first check skipped it", async () => {
            finish("s1");
            chats.get("s1")?.requests.add("r1");
            await advance(5_000);
            expect(sent).toEqual([]);
            chats.get("s1")?.requests.clear();
            finish("s1");
            await advance(5_000);
            expect(sent).toHaveLength(1);
        });

        test("when it stopped counting while the connection opened", async () => {
            finish("s1");
            connecting = () => chats.get("s1")?.requests.add("r1");
            await advance(5_000);
            expect(sent).toEqual([]);
            connecting = () => {};
            chats.get("s1")?.requests.clear();
            finish("s1");
            await advance(5_000);
            expect(sent).toHaveLength(1);
        });

        test("when it is reported again while a retry waits", async () => {
            answer = () => ({ ...UNREACHABLE, retryAfterMs: 15 * MINUTE });
            finish("s1");
            await advance(5_000);
            finish("s1");
            await advance(MINUTE);
            expect(sent).toHaveLength(1);
            answer = () => ({ ok: true });
            await advance(15 * MINUTE);
            expect(sent).toHaveLength(2);
        });
    });

    describe("failures", () => {
        beforeEach(() => {
            phone("a", ON);
            chat("s1");
        });

        test("a retry after 15 minutes for a request that is still open", async () => {
            answer = () => ({ ...UNREACHABLE, retryAfterMs: 15 * MINUTE });
            ask("s1");
            await advance(2_000);
            phones[0].registration = { ...phones[0].registration, token: "newer" };
            await advance(15 * MINUTE - 1);
            expect(sent).toHaveLength(1);
            await advance(1);
            expect(sentTo()).toEqual(["s1>token-a", "s1>newer"]);
            expect(sent[1]?.expiresAt).toBe(sent[0]?.expiresAt);
            await advance(HOUR);
            expect(sent).toHaveLength(2);
            expect(noted.map((note) => note.token)).toEqual(["token-a", "newer"]);
            expect(warn).toHaveBeenCalledTimes(2);
        });

        test.each<[string, () => void]>([
            ["revoked", () => (phones = [])],
            ["answered", () => chats.get("s1")?.requests.clear()],
        ])("no retry once it is %s", async (_name, change) => {
            answer = () => UNREACHABLE;
            ask("s1");
            await advance(2_000);
            change();
            await advance(HOUR);
            expect(sent).toHaveLength(1);
        });

        test("no retry after the alert's hour, also when the Mac slept", async () => {
            answer = () => ({ ...UNREACHABLE, retryAfterMs: HOUR });
            ask("s1");
            await advance(2_000);
            expect(timers).toEqual([]);

            answer = () => UNREACHABLE;
            ask("s1", "r2");
            await advance(2_000);
            expect(sent).toHaveLength(2);
            now += HOUR;
            await advance(0);
            expect(sent).toHaveLength(2);
        });

        test("a refused token is noted, and warned about without the token or the text", async () => {
            const refused: ApnsResult = {
                ok: false,
                reason: "bad-token",
                message: "Apple refused the notification: Unregistered",
            };
            answer = () => refused;
            ask("s1");
            await advance(HOUR);
            expect(noted).toEqual([{ phone: "a", token: "token-a", result: refused }]);
            expect(warn).toHaveBeenCalledTimes(1);
            const printed = JSON.stringify(warn.mock.calls);
            expect(printed).toContain("Unregistered");
            expect(printed).not.toContain("token-a");
            expect(printed).not.toContain("Task t1");
        });

        test("a send that never settles stops neither the next alert nor another phone", async () => {
            phone("b", ON);
            answer = (message) =>
                message.token === "token-a" ? new Promise<ApnsResult>(() => {}) : { ok: true };
            ask("s1");
            await advance(2_000);
            ask("s1", "r2");
            await advance(2_000);
            expect(sentTo()).toEqual(["s1>token-a", "s1>token-b", "s1>token-a", "s1>token-b"]);
            expect(noted.map((note) => note.phone)).toEqual(["b", "b"]);
        });

        test("a key that can't be read is told to the phones that wanted the alert", async () => {
            phone("b", OFF);
            readKey = () => Promise.reject(new Error("Couldn't read the push key."));
            ask("s1");
            await advance(2_000);
            expect(sent).toEqual([]);
            expect(noted).toEqual([
                {
                    phone: "a",
                    token: "token-a",
                    result: {
                        ok: false,
                        reason: "failed",
                        message: "Couldn't read the push key.",
                    },
                },
            ]);
        });
    });

    describe("the test", () => {
        test("goes to every phone, whatever its switches, and isn't repeated", async () => {
            phone("a", OFF);
            phone("b", ON);
            answer = (message) => (message.token === "token-a" ? { ok: true } : UNREACHABLE);
            expect(await notifier.sendTest()).toEqual({
                results: [
                    { deviceName: "Phone a", ok: true, message: null },
                    { deviceName: "Phone b", ok: false, message: "Unreachable" },
                ],
            });
            expect(sent.map(({ text, data }) => ({ text, data }))).toEqual([
                { text: "Taskflow can reach this device.", data: { device: "a" } },
                { text: "Taskflow can reach this device.", data: { device: "b" } },
            ]);
            expect(noted.map((note) => note.phone)).toEqual(["a", "b"]);
            await advance(HOUR);
            expect(sent).toHaveLength(2);
        });

        test("needs a key and a phone", async () => {
            key = null;
            await expectRejects(notifier.sendTest(), "Add a push key first");
            key = KEY;
            await expectRejects(notifier.sendTest(), "No phone is registered for notifications");
        });

        test("says when a phone was removed meanwhile", async () => {
            phone("a", ON);
            connecting = () => (phones = []);
            expect(await notifier.sendTest()).toEqual({
                results: [
                    { deviceName: "Phone a", ok: false, message: "It is no longer registered." },
                ],
            });
            expect(noted).toEqual([]);
        });
    });
});
