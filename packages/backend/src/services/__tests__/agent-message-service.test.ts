import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import {
    SDK_MAX_QUEUED_PROMPTS,
    type AgentMessageOutcome,
    type Project,
    type SdkSessionPromptResponse,
    type SdkTurnItem,
    type SessionRef,
    type Task,
} from "@taskflow/shared";
import { expectRejects } from "../../../tests/expect-rejects";
import { createAgentMessageService } from "../agent-message-service";
import { KeyedQueue } from "../keyed-queue";
import {
    QueueFullError,
    SdkSessionManager,
    UnconfirmedDeliveryError,
} from "../sdk/sdk-session-manager";
import { SdkDefinitivePreDeliveryError } from "../sdk/types";
import { QueueFakeHandle } from "../sdk/__tests__/queue-fake-handle";
import { TaskStore } from "../task-store";
import { TrayStateTracker } from "../tray-state-tracker";

type Disposition = SdkSessionPromptResponse["disposition"];
type ActivityState = "starting" | "working" | "needs-you" | null;

interface FakeChat {
    /** Not live, but known: starting, or its process couldn't be stopped. */
    notLive?: boolean;
    closing?: boolean;
    internal?: boolean;
    stopped?: boolean;
    state?: ActivityState;
    queueHeld?: boolean;
    send?: () => Promise<Disposition>;
}

interface Place {
    task?: string;
    project?: string;
}

const PROJECT = "Taskflow";

function ref(id: string, over: Partial<SessionRef> = {}): SessionRef {
    return {
        id,
        type: "claude",
        label: `Chat ${id}`,
        createdAt: "2026-12-25T10:00:00.000Z",
        mode: "sdk",
        ...over,
    };
}

/** "me" is a live chat that calls; `chats` adds others, all in the project's task "t1". */
function setup(
    others: Record<string, FakeChat> = {},
    opts: {
        resuming?: string[];
        sendingHeld?: boolean;
        terminals?: Record<string, "working" | "attention" | "idle">;
        refs?: { ref: SessionRef; place?: Place }[];
    } = {},
) {
    const chats: Record<string, FakeChat> = { me: {}, ...others };
    const terminals = opts.terminals ?? {};
    const sends: { sessionId: string; text: string; ctx: unknown; opts: unknown }[] = [];
    const listed = [
        ...Object.entries(chats).map(([id, chat]) => ({
            ref: ref(id, chat.internal ? { internal: true } : {}),
            place: { task: "t1" } as Place,
        })),
        ...Object.keys(terminals).map((id) => ({
            ref: ref(id, { mode: "cli", type: "codex" }),
            place: { task: "t1" } as Place,
        })),
    ].filter(({ ref: { id } }) => !opts.refs?.some((own) => own.ref.id === id));
    const refs = [...listed, ...(opts.refs ?? [])];
    const inPlace = (wanted: Place) =>
        refs
            .filter(
                ({ place = {} }) => place.task === wanted.task && place.project === wanted.project,
            )
            .map((entry) => entry.ref);
    const service = createAgentMessageService({
        chats: {
            // Like the manager's, without internal chats.
            listActivity: () =>
                Object.entries(chats)
                    .filter(([, chat]) => !chat.internal)
                    .map(([sessionId, chat]) => ({
                        sessionId,
                        state: chat.closing ? "starting" : (chat.state ?? null),
                        queueHeld: chat.queueHeld ?? false,
                    })),
            has: (id) => id in chats,
            isLive: (id) => id in chats && !chats[id].notLive,
            isClosing: (id) => chats[id]?.closing ?? false,
            isInternal: (id) => chats[id]?.internal ?? false,
            isStopped: (id) => chats[id]?.stopped ?? false,
            isSendingHeld: () => opts.sendingHeld ?? false,
            sendPrompt: async (sessionId, text, ctx, sendOpts) => {
                sends.push({ sessionId, text, ctx, opts: sendOpts });
                const disposition = (await chats[sessionId].send?.()) ?? "started";
                return { success: true, disposition };
            },
            readMessages: async () => ({ messages: [], olderBefore: null }),
        },
        ptyManager: { has: (id) => id in terminals },
        trayStateTracker: { getSessionStatus: (id) => terminals[id] ?? "idle" },
        taskStore: {
            listTasks: async () => [
                {
                    id: "t1",
                    projectId: "p1",
                    title: "Fix the layout",
                    sessions: inPlace({ task: "t1" }),
                } as unknown as Task,
            ],
            listProjects: async () => [
                {
                    id: "p1",
                    name: PROJECT,
                    sessions: inPlace({ project: "p1" }),
                } as unknown as Project,
            ],
            getMasterSessions: () => inPlace({}),
        },
        findSession: async (id) => {
            const found = refs.find((entry) => entry.ref.id === id);
            return found ? { session: found.ref } : null;
        },
        listResuming: () => opts.resuming ?? [],
    });
    const send = (to: string, text = "I need the iPad.", from: string | null = "me") =>
        service.send({ sessionId: from }, to, text);
    return { service, chats, sends, send };
}

describe("sending", () => {
    test("goes into the chat with the sender's name, behind the owner's queue", async () => {
        const { send, sends } = setup({ a: {} });
        expect(await send("a", "  I need\nthe iPad ")).toEqual({
            outcome: "started",
            message: "The chat was idle. Your message started a turn.",
        });
        expect(sends).toEqual([
            {
                sessionId: "a",
                text: "  I need\nthe iPad ",
                ctx: undefined,
                opts: {
                    mode: "steer",
                    sender: { sessionId: "me", label: "Chat me", canReply: true },
                },
            },
        ]);
    });

    const queued = async (): Promise<Disposition> => "queued";
    const accepted: [string, FakeChat, AgentMessageOutcome, string, boolean?][] = [
        [
            "steered",
            { send: async () => "steered" },
            "delivered",
            "Your message went into the running turn.",
        ],
        [
            "stopped by the owner",
            { stopped: true, queueHeld: true, send: queued },
            "queued-stopped",
            "The user stopped this chat. It gets the message when the user goes on with it.",
        ],
        [
            "waiting for the owner",
            { state: "needs-you", send: queued },
            "queued-user",
            "The chat waits for the user. It gets the message after that.",
        ],
        [
            "with a paused queue",
            { state: "working", queueHeld: true, send: queued },
            "queued-paused",
            "The chat's queue is paused. It gets the message when the user resumes it.",
        ],
        [
            "stopped, with a restart coming",
            { stopped: true, queueHeld: true, send: queued },
            "queued-stopped",
            "The user stopped this chat. It gets the message when the user goes on with it.",
            true,
        ],
        [
            "with a paused queue and a restart coming",
            { queueHeld: true, send: queued },
            "queued-paused",
            "The chat's queue is paused. It gets the message when the user resumes it.",
            true,
        ],
        [
            "with a restart coming",
            { send: queued },
            "queued-restart",
            "Taskflow is about to restart. The message goes out afterwards.",
            true,
        ],
        [
            "working",
            { state: "working", send: queued },
            "queued",
            "The chat gets the message when its turn ends.",
        ],
    ];
    test.each(accepted)("a chat %s", async (_what, chat, outcome, message, sendingHeld) => {
        const { send } = setup({ a: chat }, { sendingHeld: sendingHeld === true });
        expect(await send("a")).toEqual({ outcome, message });
    });

    test("a chat that was stopped when the message came, whatever it does by now", async () => {
        const chat: FakeChat = { stopped: true };
        chat.send = async () => {
            chat.stopped = false;
            return "queued";
        };
        expect(await setup({ a: chat }).send("a")).toMatchObject({ outcome: "queued-stopped" });
    });

    test("a chat that is stopped while the message is on its way", async () => {
        const chat: FakeChat = { state: "working" };
        chat.send = async () => {
            Object.assign(chat, { state: null, stopped: true, queueHeld: true });
            return "queued";
        };
        expect(await setup({ a: chat }).send("a")).toMatchObject({ outcome: "queued-stopped" });
    });

    test("refuses a message without text, one that is too long, and one to oneself", async () => {
        const { send, sends } = setup({ a: {} });
        expect(await send("a", " \n")).toEqual({
            outcome: "empty",
            message: "The message is empty.",
        });
        // Two bytes each: the limit is about bytes.
        expect(await send("a", "é".repeat(8 * 1024 + 1))).toEqual({
            outcome: "too-long",
            message: "The message is too long. The limit is 16 KB.",
        });
        expect(await send("me")).toEqual({ outcome: "self", message: "That is your own chat." });
        expect(sends).toEqual([]);
        expect(await send("a", "é".repeat(8 * 1024))).toMatchObject({ outcome: "started" });
    });

    test("terminal and background sessions can't receive", async () => {
        const { send, sends } = setup(
            { nightly: { internal: true } },
            {
                terminals: { term: "idle" },
                refs: [
                    { ref: ref("ended", { mode: undefined }) },
                    { ref: ref("ran", { internal: true }) },
                ],
            },
        );
        for (const id of ["nightly", "term", "ended", "ran"]) {
            expect(await send(id)).toEqual({
                outcome: "cannot-receive",
                message: "This session can't receive messages.",
            });
        }
        expect(sends).toEqual([]);
    });

    test("a chat that starts, resumes or closes isn't ready, and never closed", async () => {
        const { send, sends } = setup(
            {
                starting: { notLive: true, state: "starting" },
                closing: { closing: true },
                // Live again, but Taskflow has yet to tell it to go on.
                resumed: { stopped: true },
            },
            { resuming: ["later", "resumed"], refs: [{ ref: ref("later") }] },
        );
        for (const id of ["starting", "closing", "resumed", "later"]) {
            expect(await send(id)).toEqual({
                outcome: "not-ready",
                message: "The chat isn't ready yet. Try again in a moment.",
            });
        }
        expect(sends).toEqual([]);
    });

    test("a chat that isn't running is closed", async () => {
        const { send } = setup({}, { refs: [{ ref: ref("interrupted") }] });
        for (const id of ["interrupted", "unknown"]) {
            expect(await send(id)).toEqual({
                outcome: "closed",
                message: "The chat is closed.",
            });
        }
    });

    test("a terminal agent can send, but gets no reply", async () => {
        const { send, sends } = setup({ a: {} }, { terminals: { term: "working" } });
        await send("a", "hi", "term");
        expect(sends[0].opts).toMatchObject({
            sender: { sessionId: "term", label: "Chat term", canReply: false },
        });
    });

    test("a background run gets no reply, and a chat without a name goes by its agent", async () => {
        const { send, sends } = setup(
            { a: {}, nightly: { internal: true } },
            { refs: [{ ref: ref("nightly", { internal: true, label: " ", type: "codex" }) }] },
        );
        await send("a", "hi", "nightly");
        expect(sends[0].opts).toMatchObject({ sender: { label: "codex", canReply: false } });
    });

    test("nobody can send without a known session", async () => {
        const { send, sends } = setup({ a: {} });
        for (const from of [null, "stranger"]) {
            expect(await send("a", "hi", from)).toEqual({
                outcome: "failed",
                message: "Your session isn't known to Taskflow.",
            });
        }
        expect(sends).toEqual([]);
    });

    const rejects = (error: Error, after?: Partial<FakeChat>): FakeChat => {
        const chat: FakeChat = {
            send: () => {
                Object.assign(chat, after);
                return Promise.reject(error);
            },
        };
        return chat;
    };

    test("says why a message wasn't taken", async () => {
        const { send } = setup({
            full: rejects(new QueueFullError("Queue is full (up to 20 messages)")),
            lost: rejects(new UnconfirmedDeliveryError("steered message", new Error("gone"))),
            broken: rejects(new Error("The agent said no")),
        });
        expect(await send("full")).toMatchObject({ outcome: "queue-full" });
        expect(await send("lost")).toEqual({
            outcome: "unconfirmed",
            message:
                "It isn't certain that the chat got the message. Read the chat before you send it again.",
        });
        expect(await send("broken")).toEqual({ outcome: "failed", message: "The agent said no" });
    });

    test("a chat that goes away during the send isn't ready or is closed", async () => {
        const error = new SdkDefinitivePreDeliveryError("Claude SDK session is closed");
        const { send, chats } = setup({ a: rejects(error, { closing: true }) });
        expect(await send("a")).toMatchObject({ outcome: "not-ready" });
        chats.b = {
            send: () => {
                delete chats.b;
                return Promise.reject(error);
            },
        };
        expect(await send("b")).toMatchObject({ outcome: "closed" });
    });
});

describe("the list", () => {
    test("has every running agent with its state, and marks the caller", async () => {
        const { service } = setup(
            {
                working: { state: "working" },
                asking: { state: "needs-you" },
                stopped: { stopped: true },
                starting: { notLive: true, state: "starting" },
                resumed: { stopped: true },
            },
            {
                resuming: ["resumed", "later"],
                terminals: { t1: "working", t2: "attention", t3: "idle" },
                refs: [{ ref: ref("later"), place: { task: "t1" } }],
            },
        );
        const list = await service.list({ sessionId: "me" });
        expect(Object.fromEntries(list.map(({ id, state }) => [id, state]))).toEqual({
            me: "idle",
            working: "working",
            asking: "waiting-for-user",
            stopped: "stopped",
            starting: "starting",
            resumed: "starting",
            later: "starting",
            t1: "working",
            t2: "waiting-for-user",
            t3: "idle",
        });
        expect(list.filter(({ canReceive }) => !canReceive).map(({ id }) => id)).toEqual([
            "t1",
            "t2",
            "t3",
        ]);
        expect(list.find(({ id }) => id === "me")).toEqual({
            id: "me",
            name: "Chat me",
            agent: "claude",
            workspace: PROJECT,
            task: { id: "t1", title: "Fix the layout" },
            state: "idle",
            canReceive: true,
            self: true,
        });
        expect(list.filter(({ self }) => self)).toHaveLength(1);
    });

    test("names the project or the Master workspace of a chat without a task", async () => {
        const { service } = setup(
            { p: {}, m: {} },
            {
                refs: [
                    { ref: ref("p"), place: { project: "p1" } },
                    { ref: ref("m"), place: {} },
                ],
            },
        );
        const list = await service.list({ sessionId: null });
        const places = list.map(({ id, workspace, task }) => ({ id, workspace, task }));
        expect(places).toContainEqual({ id: "p", workspace: PROJECT, task: undefined });
        expect(places).toContainEqual({ id: "m", workspace: "Master Workspace", task: undefined });
    });

    test("leaves out what isn't an agent, runs in the background, or isn't running", async () => {
        const { service } = setup(
            { nightly: { internal: true }, leaving: { closing: true } },
            {
                terminals: { shell: "idle", editor: "idle", remote: "idle", hidden: "idle" },
                refs: [
                    { ref: ref("shell", { type: "shell", mode: undefined }) },
                    { ref: ref("editor", { type: "editor", mode: undefined }) },
                    { ref: ref("remote", { mode: "cli", remoteControl: true }) },
                    { ref: ref("hidden", { mode: "cli", internal: true }) },
                    { ref: ref("interrupted") },
                    { ref: ref("ended", { mode: "cli" }) },
                ],
            },
        );
        expect((await service.list({ sessionId: "me" })).map(({ id }) => id)).toEqual(["me"]);
    });
});

describe("reading", () => {
    test("a terminal and an unknown chat are errors that say so", async () => {
        const { service } = setup({}, { terminals: { term: "idle" } });
        await expectRejects(service.read("term", {}), "isn't a chat");
        await expectRejects(service.read("unknown", {}), "no open chat");
        expect(await service.read("me", {})).toEqual({ messages: [], olderBefore: null });
    });
});

/** The parts that rely on what `SdkSessionManager` does, with the real one. */
describe("with the real manager", () => {
    const AT = "2026-12-25T10:00:00.000Z";
    let dir: string;
    let manager: SdkSessionManager;
    let queue: KeyedQueue;

    beforeEach(async () => {
        dir = await mkdtemp(join(tmpdir(), "agent-message-"));
        const taskStore = new TaskStore({
            projectsFile: join(dir, "projects.json"),
            tasksDir: join(dir, "tasks"),
            archiveDir: join(dir, "archive"),
            taskLogsDir: join(dir, "task-logs"),
            sessionLogsDir: join(dir, "session-logs"),
            masterSessionsFile: join(dir, "master-sessions.json"),
        });
        await taskStore.init();
        queue = new KeyedQueue();
        manager = new SdkSessionManager({
            taskStore,
            trayStateTracker: new TrayStateTracker(),
            broadcast: () => {},
            sendToClient: () => true,
            sessionQueue: queue,
            getLiveOrStartingOwner: () => ({ taskId: "task-1" }),
        });
    });

    afterEach(async () => {
        await queue.drain();
        await rm(dir, { recursive: true, force: true });
    });

    function start({ steering = true } = {}) {
        const handle = new QueueFakeHandle();
        handle.activeSteering = steering;
        const { onEvent } = manager.registerLiveSession({
            sessionId: "s",
            agentType: "claude",
            handle,
        });
        const say = (item: SdkTurnItem) => onEvent({ type: "item.upsert", item });
        return { handle, onEvent, say };
    }
    const base = (id: string) => ({ id, turnId: "turn", createdAt: AT });
    const service = () =>
        createAgentMessageService({
            chats: manager,
            ptyManager: { has: () => false },
            trayStateTracker: { getSessionStatus: () => "idle" },
            taskStore: {
                listTasks: async () => [],
                listProjects: async () => [],
                getMasterSessions: () => [],
            },
            findSession: async (id) => ({ session: ref(id) }),
            listResuming: () => [],
        });
    const ids = ({ messages }: { messages: { id: string }[] }) => messages.map(({ id }) => id);

    test("reads messages only, with who wrote them", async () => {
        const { say } = start();
        const sender = { sessionId: "b", label: "Astra", canReply: true };
        say({ ...base("u"), kind: "user_message", text: "Go" });
        say({ ...base("r"), kind: "reasoning", text: "hm", streaming: false });
        say({
            ...base("c"),
            kind: "command_execution",
            command: "ls",
            status: "completed",
            output: "x",
        });
        say({ ...base("g"), kind: "user_message", text: "The iPad?", sender });
        say({ ...base("a"), kind: "assistant_message", text: "Done", streaming: false });
        say({ ...base("e"), kind: "assistant_message", text: " ", streaming: true });
        expect(await service().read("s", {})).toEqual({
            messages: [
                { id: "u", at: AT, from: "user", text: "Go" },
                { id: "g", at: AT, from: "agent", sender, text: "The iPad?" },
                { id: "a", at: AT, from: "assistant", text: "Done" },
            ],
            olderBefore: null,
        });
    });

    test("pages back without giving a message twice", async () => {
        const { say } = start();
        for (let i = 1; i <= 5; i += 1) {
            say({ ...base(`m${i}`), kind: "user_message", text: `${i}` });
            say({ ...base(`r${i}`), kind: "reasoning", text: "hm", streaming: false });
        }
        const newest = await service().read("s", { limit: 2 });
        expect(ids(newest)).toEqual(["m4", "m5"]);
        expect(newest.olderBefore).toBe("m4");
        const middle = await service().read("s", { limit: 2, before: "m4" });
        expect(ids(middle)).toEqual(["m2", "m3"]);
        const oldest = await service().read("s", { limit: 2, before: "m2" });
        expect(ids(oldest)).toEqual(["m1"]);
        expect(oldest.olderBefore).toBeNull();
        await expectRejects(service().read("s", { before: "r3" }), "r3");
    });

    test("gives 10 messages unless asked, and never more than 50", async () => {
        const { say } = start();
        for (let i = 1; i <= 60; i += 1) {
            say({ ...base(`m${i}`), kind: "user_message", text: `${i}` });
        }
        expect(ids(await service().read("s", {}))).toHaveLength(10);
        expect(ids(await service().read("s", { limit: 500 }))).toHaveLength(50);
    });

    test("cuts a long message, but not through a character", async () => {
        const { say } = start();
        say({ ...base("m"), kind: "user_message", text: `${"y".repeat(3_999)}😀 and more` });
        const { messages } = await service().read("s", {});
        expect(messages).toEqual([
            { id: "m", at: AT, from: "user", text: "y".repeat(3_999), truncated: true },
        ]);
    });

    test("a full queue and a steer without an answer are told apart", async () => {
        const { handle, onEvent } = start();
        onEvent({ type: "turn.started", turnId: "turn", startedAt: AT });
        handle.steerImpl = () => Promise.reject(new Error("no answer"));
        const send = (text = "hi") => service().send({ sessionId: "me" }, "s", text);
        expect(await send()).toMatchObject({ outcome: "unconfirmed" });
        // That message waits as unconfirmed and holds the queue.
        for (let i = 1; i < SDK_MAX_QUEUED_PROMPTS; i += 1) {
            expect(await send()).toMatchObject({ outcome: "queued-paused" });
        }
        expect(await send()).toMatchObject({ outcome: "queue-full" });
    });

    test("messages too big for the queue together count as a full queue", async () => {
        const { onEvent } = start({ steering: false });
        onEvent({ type: "turn.started", turnId: "turn", startedAt: AT });
        const outcomes: string[] = [];
        for (let i = 0; i < 12; i += 1) {
            const { outcome } = await service().send(
                { sessionId: "me" },
                "s",
                "x".repeat(16 * 1024),
            );
            outcomes.push(outcome);
        }
        expect(outcomes[0]).toBe("queued");
        expect(outcomes.at(-1)).toBe("queue-full");
    });
});
