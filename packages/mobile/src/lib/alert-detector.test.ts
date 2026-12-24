import { beforeEach, describe, expect, test } from "bun:test";
import type { MobileStoreState } from "@taskflow/mobile-core";
import {
    DEFAULT_PHONE_ALERT_SETTINGS,
    MSG,
    type ChatNotifications,
    type PhoneAlertSettings,
    type Project,
    type SdkPendingRequestsChangedEvent,
    type SessionExitedEvent,
    type SessionRef,
    type SessionStatusEvent,
    type Task,
    type WsEvent,
} from "@taskflow/shared";

import {
    ATTENTION_SETTLE_MS,
    createAlertDetector,
    OWNER_WAIT_MS,
    type AlertDetector,
    type MobileAlert,
} from "./alert-detector";

function session(id: string, type: SessionRef["type"], mode?: "sdk"): SessionRef {
    return { id, type, label: type, createdAt: "2026-12-17T10:00:00Z", ...(mode ? { mode } : {}) };
}

const EVERYTHING: PhoneAlertSettings = { enabled: true, requests: true, finished: true };

function task(id: string, title: string, sessions: SessionRef[], parentId?: string): Task {
    return {
        id,
        projectId: "p1",
        ...(parentId ? { parentId } : {}),
        title,
        description: "",
        notes: "",
        worktree: { enabled: false, path: null, branch: null, pr: null },
        sessions,
        attributes: [],
        createdAt: "2026-12-17T10:00:00Z",
        status: "active",
        archivedAt: null,
        pinned: false,
    };
}

function project(id: string, name: string, sessions: SessionRef[] = []): Project {
    return { id, name, path: `/src/${id}`, sessions, attributes: [], createdAt: "2026-12-17" };
}

type StoreSlice = Pick<
    MobileStoreState,
    | "projects"
    | "tasks"
    | "masterSessions"
    | "sessionStatuses"
    | "sessionOutcomes"
    | "pendingCountsBySession"
    | "pendingKindBySession"
>;

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
    return Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));
}

/** A tiny store: `apply` mirrors the mobile store's handling of the events these tests send. */
function makeStore(initial: Partial<StoreSlice>) {
    let state: StoreSlice = {
        projects: [],
        tasks: [],
        masterSessions: null,
        sessionStatuses: {},
        sessionOutcomes: {},
        pendingCountsBySession: {},
        pendingKindBySession: {},
        ...initial,
    };
    return {
        get: () => state as MobileStoreState,
        /** A reload replacing part of the store, as loadInitialData does after a reconnect. */
        load(next: Partial<StoreSlice>) {
            state = { ...state, ...next };
        },
        apply(event: WsEvent) {
            if (event.type === MSG.SESSION_STATUS) {
                const p = event.payload as SessionStatusEvent;
                state = {
                    ...state,
                    sessionStatuses:
                        p.status === null
                            ? without(state.sessionStatuses, p.sessionId)
                            : { ...state.sessionStatuses, [p.sessionId]: p.status },
                    sessionOutcomes: p.outcome
                        ? { ...state.sessionOutcomes, [p.sessionId]: { id: p.outcome, at: null } }
                        : without(state.sessionOutcomes, p.sessionId),
                };
            } else if (event.type === MSG.SESSION_EXITED) {
                const p = event.payload as SessionExitedEvent;
                state = {
                    ...state,
                    sessionStatuses: without(state.sessionStatuses, p.sessionId),
                    pendingCountsBySession: without(state.pendingCountsBySession, p.sessionId),
                };
            } else if (event.type === MSG.SDK_PENDING_REQUESTS_CHANGED) {
                const p = event.payload as SdkPendingRequestsChangedEvent;
                state = {
                    ...state,
                    pendingCountsBySession:
                        p.count > 0
                            ? { ...state.pendingCountsBySession, [p.sessionId]: p.count }
                            : without(state.pendingCountsBySession, p.sessionId),
                };
            } else if (event.type === MSG.TASK_UPDATED) {
                const t = event.payload as Task;
                state = { ...state, tasks: state.tasks.map((x) => (x.id === t.id ? t : x)) };
            }
        },
    };
}

function makeScheduler() {
    let now = 0;
    let timers: { at: number; run: () => void; cancelled: boolean }[] = [];
    return {
        schedule(run: () => void, delayMs: number) {
            const timer = { at: now + delayMs, run, cancelled: false };
            timers.push(timer);
            return () => {
                timer.cancelled = true;
            };
        },
        advance(ms: number) {
            now += ms;
            const due = timers.filter((t) => t.at <= now && !t.cancelled);
            timers = timers.filter((t) => t.at > now && !t.cancelled);
            for (const t of due) t.run();
        },
        pending: () => timers.filter((t) => !t.cancelled).length,
    };
}

const status = (
    sessionId: string,
    s: SessionStatusEvent["status"],
    extra: Partial<SessionStatusEvent> = {},
): WsEvent => ({
    type: MSG.SESSION_STATUS,
    payload: { sessionId, status: s, ...extra },
});
const pending = (payload: SdkPendingRequestsChangedEvent): WsEvent => ({
    type: MSG.SDK_PENDING_REQUESTS_CHANGED,
    payload,
});
const exited = (sessionId: string): WsEvent => ({
    type: MSG.SESSION_EXITED,
    payload: { sessionId, exitCode: 0 },
});

describe("alert detector", () => {
    let store: ReturnType<typeof makeStore>;
    let scheduler: ReturnType<typeof makeScheduler>;
    let alerts: MobileAlert[];
    let foreground: boolean;
    let settings: PhoneAlertSettings;
    let detector: AlertDetector;
    let nextId: number;

    const send = (event: WsEvent) => {
        detector.handle(event, store.get());
        store.apply(event);
    };

    const setup = (initial: Partial<StoreSlice>) => {
        // Tasks live in project p1; the sidebar shows a task only once its project is loaded.
        store = makeStore({ projects: [project("p1", "Demo")], ...initial });
        scheduler = makeScheduler();
        alerts = [];
        foreground = true;
        settings = EVERYTHING;
        nextId = 0;
        detector = createAlertDetector({
            emit: (alert) => alerts.push(alert),
            getState: store.get,
            isForeground: () => foreground,
            settings: () => settings,
            schedule: scheduler.schedule,
            newId: () => `a${++nextId}`,
        });
    };

    const sdkTask = () => task("t1", "Fix login", [session("s1", "claude", "sdk")]);

    beforeEach(() => setup({ tasks: [sdkTask()] }));

    test("a pending request opening emits one approval alert", () => {
        send(
            pending({
                sessionId: "s1",
                count: 1,
                kind: "approval",
                openedKind: "approval",
                openedRequestId: "r1",
            }),
        );
        expect(alerts).toEqual([
            {
                id: "a1",
                kind: "approval",
                sessionId: "s1",
                workspaceId: "t1",
                text: "Claude needs approval in Fix login",
                requestId: "r1",
                outcome: null,
            },
        ]);
    });

    test("a task without a title doesn't show its description, which can be the prompt", () => {
        setup({ tasks: [{ ...sdkTask(), title: " ", description: "drop the users table" }] });
        send(pending({ sessionId: "s1", count: 1, kind: "approval", openedKind: "approval" }));
        expect(alerts.map((a) => a.text)).toEqual(["Claude needs approval in an untitled task"]);
    });

    test("the alert kind is openedKind, not the oldest request's kind", () => {
        setup({ tasks: [sdkTask()], pendingCountsBySession: { s1: 1 } });
        send(
            pending({
                sessionId: "s1",
                count: 2,
                kind: "approval",
                openedKind: "question",
                openedRequestId: "r2",
            }),
        );
        expect(alerts).toHaveLength(1);
        expect(alerts[0]?.kind).toBe("question");
        expect(alerts[0]?.text).toBe("Claude has a question in Fix login");
        expect(alerts[0]?.requestId).toBe("r2");
    });

    test("two approvals in one session: the second alert carries the second request", () => {
        send(
            pending({
                sessionId: "s1",
                count: 1,
                kind: "approval",
                openedKind: "approval",
                openedRequestId: "r1",
            }),
        );
        send(
            pending({
                sessionId: "s1",
                count: 2,
                kind: "approval",
                openedKind: "approval",
                openedRequestId: "r2",
            }),
        );
        expect(alerts.map((a) => a.requestId)).toEqual(["r1", "r2"]);
    });

    test("a plan alert says the plan is ready", () => {
        send(
            pending({
                sessionId: "s1",
                count: 1,
                kind: "plan",
                openedKind: "plan",
                openedRequestId: "r1",
            }),
        );
        expect(alerts[0]?.text).toBe("Claude has a plan ready in Fix login");
    });

    test("a broadcast without openedKind emits nothing", () => {
        setup({ tasks: [sdkTask()], pendingCountsBySession: { s1: 2 } });
        send(pending({ sessionId: "s1", count: 1, kind: "approval" }));
        send(pending({ sessionId: "s1", count: 0 }));
        expect(alerts).toEqual([]);
    });

    test("working → attention with nothing pending waits the settle time, then emits waiting", () => {
        send(status("s1", "working"));
        send(status("s1", "attention"));
        expect(alerts).toEqual([]);
        scheduler.advance(ATTENTION_SETTLE_MS - 1);
        expect(alerts).toEqual([]);
        scheduler.advance(1);
        expect(alerts).toHaveLength(1);
        expect(alerts[0]).toMatchObject({
            kind: "waiting",
            text: "Claude is waiting for you in Fix login",
            requestId: null,
        });
    });

    test("working → attention with an unseen outcome and nothing pending still alerts waiting", () => {
        send(status("s1", "working", { mode: "sdk", outcome: null }));
        send(status("s1", "attention", { mode: "sdk", outcome: "o1" }));
        scheduler.advance(ATTENTION_SETTLE_MS);
        expect(alerts.map((a) => [a.kind, a.outcome])).toEqual([["waiting", "o1"]]);
    });

    test("a request has no outcome", () => {
        send(pending({ sessionId: "s1", count: 1, openedKind: "approval", openedRequestId: "r1" }));
        expect(alerts.map((a) => [a.requestId, a.outcome])).toEqual([["r1", null]]);
    });

    test("a null status after attention cancels the settle and alerts nothing", () => {
        send(status("s1", "working", { mode: "sdk", outcome: null }));
        send(status("s1", "attention", { mode: "sdk", outcome: "o1" }));
        send(status("s1", null, { mode: "sdk", outcome: null }));
        expect(store.get().sessionStatuses).toEqual({});
        expect(scheduler.pending()).toBe(0);
        scheduler.advance(ATTENTION_SETTLE_MS);
        expect(alerts).toEqual([]);
    });

    test("a stale pending count the reload clears during the settle doesn't block waiting", () => {
        setup({ tasks: [sdkTask()], pendingCountsBySession: { s1: 1 } });
        send(status("s1", "working"));
        send(status("s1", "attention"));
        store.load({ pendingCountsBySession: {} }); // the reload
        scheduler.advance(ATTENTION_SETTLE_MS);
        expect(alerts.map((a) => a.kind)).toEqual(["waiting"]);
    });

    test("attention that wasn't preceded by working emits nothing", () => {
        send(status("s1", "initializing"));
        send(status("s1", "attention"));
        scheduler.advance(ATTENTION_SETTLE_MS);
        expect(alerts).toEqual([]);
    });

    test("attention followed by an opened question emits only the question", () => {
        send(status("s1", "working"));
        send(status("s1", "attention"));
        scheduler.advance(100);
        send(
            pending({
                sessionId: "s1",
                count: 1,
                kind: "question",
                openedKind: "question",
                openedRequestId: "q1",
            }),
        );
        scheduler.advance(ATTENTION_SETTLE_MS * 2);
        expect(alerts.map((a) => a.kind)).toEqual(["question"]);
    });

    describe("CLI sessions", () => {
        beforeEach(() => setup({ tasks: [task("t1", "Fix login", [session("c1", "codex")])] }));

        test("hook working → attention emits waiting", () => {
            send(status("c1", "working", { mode: "cli" }));
            send(status("c1", "attention", { mode: "cli" }));
            scheduler.advance(ATTENTION_SETTLE_MS);
            expect(alerts.map((a) => a.text)).toEqual(["Codex is waiting for you in Fix login"]);
        });

        test("an activity-derived attention emits nothing", () => {
            send(status("c1", "working", { mode: "cli", source: "activity" }));
            send(status("c1", "attention", { mode: "cli", source: "activity" }));
            scheduler.advance(ATTENTION_SETTLE_MS);
            expect(alerts).toEqual([]);
        });

        test("hook working → activity attention → hook attention emits exactly one waiting", () => {
            send(status("c1", "working", { mode: "cli" }));
            send(status("c1", "attention", { mode: "cli", source: "activity" }));
            scheduler.advance(ATTENTION_SETTLE_MS);
            send(status("c1", "attention", { mode: "cli" }));
            scheduler.advance(ATTENTION_SETTLE_MS);
            expect(alerts.map((a) => a.kind)).toEqual(["waiting"]);
        });

        test("a terminal redraw after the hook's attention doesn't cancel the waiting alert", () => {
            send(status("c1", "working", { mode: "cli" }));
            send(status("c1", "attention", { mode: "cli" }));
            send(status("c1", "working", { mode: "cli", source: "activity" }));
            scheduler.advance(ATTENTION_SETTLE_MS);
            expect(alerts.map((a) => a.kind)).toEqual(["waiting"]);
        });

        test("a hook working after attention still cancels the waiting alert", () => {
            send(status("c1", "working", { mode: "cli" }));
            send(status("c1", "attention", { mode: "cli" }));
            send(status("c1", "working", { mode: "cli" }));
            scheduler.advance(ATTENTION_SETTLE_MS);
            expect(alerts).toEqual([]);
        });

        test("connected mid-turn: with no hook status yet, the snapshot's working counts", () => {
            setup({
                tasks: [task("t1", "Fix login", [session("c1", "codex")])],
                sessionStatuses: { c1: "working" },
            });
            send(status("c1", "attention", { mode: "cli" }));
            scheduler.advance(ATTENTION_SETTLE_MS);
            expect(alerts.map((a) => a.kind)).toEqual(["waiting"]);
        });

        test("after a reconnect, hook statuses from before it give way to the snapshot", () => {
            send(status("c1", "working", { mode: "cli" }));
            send(status("c1", "attention", { mode: "cli" }));
            scheduler.advance(ATTENTION_SETTLE_MS);
            // Offline while the next turn started; the reload says working.
            detector.resynced();
            store.apply(status("c1", "working", { mode: "cli" })); // the reload, not an event
            send(status("c1", "attention", { mode: "cli", source: "activity" }));
            send(status("c1", "attention", { mode: "cli" }));
            scheduler.advance(ATTENTION_SETTLE_MS);
            expect(alerts.map((a) => a.kind)).toEqual(["waiting", "waiting"]);
        });

        test("a reconnect: terminal output before the reload doesn't pin the stale snapshot", () => {
            setup({
                tasks: [task("t1", "Fix login", [session("c1", "codex")])],
                sessionStatuses: { c1: "attention" },
            });
            // The phone was offline while the next turn started.
            detector.resynced();
            send(status("c1", "working", { mode: "cli", source: "activity" }));
            store.load({ sessionStatuses: { c1: "working" } }); // the reload
            send(status("c1", "attention", { mode: "cli" }));
            scheduler.advance(ATTENTION_SETTLE_MS);
            expect(alerts.map((a) => a.kind)).toEqual(["waiting"]);
        });

        test("connected mid-turn, then a quiet spell before the completion hook: still alerts", () => {
            setup({
                tasks: [task("t1", "Fix login", [session("c1", "codex")])],
                sessionStatuses: { c1: "working" },
            });
            send(status("c1", "attention", { mode: "cli", source: "activity" }));
            send(status("c1", "attention", { mode: "cli" }));
            scheduler.advance(ATTENTION_SETTLE_MS);
            expect(alerts.map((a) => a.kind)).toEqual(["waiting"]);
        });

        test("an exit does not emit an alert", () => {
            send(exited("c1"));
            expect(alerts).toEqual([]);
        });
    });

    test("session exits do not emit alerts", () => {
        send(exited("nope"));
        send(exited("s1"));
        send({ type: MSG.TASK_UPDATED, payload: task("t1", "Fix login", []) });
        send(exited("s1"));
        expect(alerts).toEqual([]);
    });

    describe("a pending waiting timer is dropped", () => {
        beforeEach(() => {
            send(status("s1", "working"));
            send(status("s1", "attention"));
        });

        test("when the session goes back to working", () => {
            send(status("s1", "working"));
            scheduler.advance(ATTENTION_SETTLE_MS);
            expect(alerts).toEqual([]);
        });

        test("when the session exits (nothing is emitted)", () => {
            send(exited("s1"));
            scheduler.advance(ATTENTION_SETTLE_MS);
            expect(alerts).toEqual([]);
        });

        test("when the app leaves the foreground and comes back", () => {
            foreground = false;
            detector.backgrounded();
            foreground = true;
            scheduler.advance(ATTENTION_SETTLE_MS);
            expect(alerts).toEqual([]);
            expect(scheduler.pending()).toBe(0);
        });

        test("when dispose() runs", () => {
            detector.dispose();
            scheduler.advance(ATTENTION_SETTLE_MS);
            expect(alerts).toEqual([]);
            expect(scheduler.pending()).toBe(0);
        });
    });

    test("in the background nothing is emitted, and a timer firing there emits nothing", () => {
        foreground = false;
        send(
            pending({
                sessionId: "s1",
                count: 1,
                kind: "approval",
                openedKind: "approval",
                openedRequestId: "r1",
            }),
        );
        send(exited("s1"));
        expect(alerts).toEqual([]);

        setup({ tasks: [sdkTask()] });
        send(status("s1", "working"));
        send(status("s1", "attention"));
        foreground = false;
        scheduler.advance(ATTENTION_SETTLE_MS);
        expect(alerts).toEqual([]);
    });

    test("after dispose() handle() does nothing", () => {
        detector.dispose();
        send(
            pending({
                sessionId: "s1",
                count: 1,
                kind: "approval",
                openedKind: "approval",
                openedRequestId: "r1",
            }),
        );
        expect(alerts).toEqual([]);
    });

    test("a project-level session uses the project name", () => {
        setup({ projects: [project("p1", "taskflow", [session("ps", "codex", "sdk")])] });
        send(
            pending({
                sessionId: "ps",
                count: 1,
                kind: "approval",
                openedKind: "approval",
                openedRequestId: "r1",
            }),
        );
        expect(alerts[0]).toMatchObject({
            text: "Codex needs approval in taskflow",
            workspaceId: "project:p1",
        });
    });

    test("a subtask's session never alerts, while a top-level task's in the same batch does", () => {
        setup({
            tasks: [sdkTask(), task("sub", "Child", [session("x1", "claude", "sdk")], "t1")],
        });
        send(
            pending({
                sessionId: "x1",
                count: 1,
                kind: "approval",
                openedKind: "approval",
                openedRequestId: "r1",
            }),
        );
        send(status("x1", "working"));
        send(status("x1", "attention"));
        send(
            pending({
                sessionId: "s1",
                count: 1,
                kind: "approval",
                openedKind: "approval",
                openedRequestId: "r2",
            }),
        );
        scheduler.advance(ATTENTION_SETTLE_MS);
        send(exited("x1"));
        expect(alerts.map((a) => a.sessionId)).toEqual(["s1"]);
    });

    test("a session moved into a subtask stops alerting, including its exit", () => {
        setup({ tasks: [sdkTask(), task("sub", "Child", [], "t1")] });
        send({ type: MSG.TASK_UPDATED, payload: task("t1", "Fix login", []) });
        send({
            type: MSG.TASK_UPDATED,
            payload: task("sub", "Child", [session("s1", "claude", "sdk")], "t1"),
        });
        send(
            pending({
                sessionId: "s1",
                count: 1,
                kind: "approval",
                openedKind: "approval",
                openedRequestId: "r1",
            }),
        );
        send(exited("s1"));
        expect(alerts).toEqual([]);
    });

    test("a waiting alert whose session moved into a subtask during the settle is dropped", () => {
        setup({ tasks: [sdkTask(), task("sub", "Child", [], "t1")] });
        send(status("s1", "working"));
        send(status("s1", "attention"));
        send({ type: MSG.TASK_UPDATED, payload: task("t1", "Fix login", []) });
        send({
            type: MSG.TASK_UPDATED,
            payload: task("sub", "Child", [session("s1", "claude", "sdk")], "t1"),
        });
        scheduler.advance(ATTENTION_SETTLE_MS);
        expect(alerts).toEqual([]);
    });

    describe("a request for a session the store doesn't list yet", () => {
        const opened = () =>
            pending({
                sessionId: "s1",
                count: 1,
                kind: "approval",
                openedKind: "approval",
                openedRequestId: "r1",
            });

        beforeEach(() => setup({ tasks: [] }));

        test("alerts once the reload brings its workspace", () => {
            send(opened());
            expect(alerts).toEqual([]);
            store.load({ tasks: [sdkTask()] });
            detector.ownersChanged();
            expect(alerts.map((a) => [a.kind, a.workspaceId, a.requestId])).toEqual([
                ["approval", "t1", "r1"],
            ]);
            detector.ownersChanged();
            expect(alerts).toHaveLength(1);
        });

        test("alerts once only the master list brings it", () => {
            send(opened());
            store.load({ masterSessions: [session("s1", "claude", "sdk")] });
            detector.ownersChanged();
            expect(alerts.map((a) => [a.workspaceId, a.text, a.requestId])).toEqual([
                ["master", "Claude needs approval in Master Workspace", "r1"],
            ]);
        });

        test("is dropped when the request closed before the workspace loaded", () => {
            send(opened());
            send(pending({ sessionId: "s1", count: 0 }));
            store.load({ tasks: [sdkTask()] });
            detector.ownersChanged();
            expect(alerts).toEqual([]);
        });

        test("is dropped when the reload has no pending request for it", () => {
            send(opened());
            store.load({ tasks: [sdkTask()], pendingCountsBySession: {} });
            detector.ownersChanged();
            expect(alerts).toEqual([]);
        });

        test("is dropped when the workspace takes longer than the wait", () => {
            send(opened());
            scheduler.advance(OWNER_WAIT_MS);
            store.load({ tasks: [sdkTask()] });
            detector.ownersChanged();
            expect(alerts).toEqual([]);
        });

        test("is dropped when the session turns out to be a subtask's", () => {
            send(opened());
            store.load({
                tasks: [
                    task("t1", "Fix login", []),
                    task("sub", "Child", [session("s1", "claude", "sdk")], "t1"),
                ],
            });
            detector.ownersChanged();
            store.load({ tasks: [sdkTask()] });
            detector.ownersChanged();
            expect(alerts).toEqual([]);
        });

        test("names no request once one of several closed: the oldest open kind is shown", () => {
            send(
                pending({
                    sessionId: "s1",
                    count: 1,
                    kind: "question",
                    openedKind: "question",
                    openedRequestId: "q1",
                }),
            );
            send(
                pending({
                    sessionId: "s1",
                    count: 2,
                    kind: "question",
                    openedKind: "approval",
                    openedRequestId: "a1",
                }),
            );
            send(pending({ sessionId: "s1", count: 1, kind: "question" })); // a1 approved
            store.load({ tasks: [sdkTask()] });
            detector.ownersChanged();
            expect(alerts.map((a) => [a.kind, a.requestId])).toEqual([["question", null]]);
        });

        test("waits for the task's project too, as the sidebar does", () => {
            store.load({ projects: [] });
            send(opened());
            store.load({ tasks: [sdkTask()] });
            detector.ownersChanged();
            expect(alerts).toEqual([]);
            store.load({ projects: [project("p1", "Demo")] });
            detector.ownersChanged();
            expect(alerts.map((a) => a.requestId)).toEqual(["r1"]);
        });

        test("is dropped when the session exits before the workspace loads", () => {
            send(opened());
            send(exited("s1"));
            store.load({ tasks: [sdkTask()], pendingCountsBySession: { s1: 1 } });
            detector.ownersChanged();
            expect(alerts).toEqual([]);
        });

        test("is dropped on a reconnect: the request may have closed while offline", () => {
            send(opened());
            detector.resynced();
            store.load({ tasks: [sdkTask()] }); // TASK_LIST lands before the pending list
            detector.ownersChanged();
            expect(alerts).toEqual([]);
        });

        test("is dropped when the app goes to the background", () => {
            send(opened());
            detector.backgrounded();
            store.load({ tasks: [sdkTask()] });
            detector.ownersChanged();
            expect(alerts).toEqual([]);
        });

        test("is not held while the app is in the background", () => {
            foreground = false;
            send(opened());
            foreground = true;
            store.load({ tasks: [sdkTask()] });
            detector.ownersChanged();
            expect(alerts).toEqual([]);
        });
    });

    describe("the notification settings", () => {
        const chat = (id: string, notifications?: ChatNotifications): SessionRef => ({
            ...session(id, "claude", "sdk"),
            ...(notifications ? { notifications } : {}),
        });
        const setupChats = (...chats: SessionRef[]) =>
            setup({ tasks: [task("t1", "Fix login", chats)] });
        const request = (sessionId: string) =>
            pending({
                sessionId,
                count: 1,
                kind: "approval",
                openedKind: "approval",
                openedRequestId: "r1",
            });
        const endTurn = (sessionId: string) => {
            send(status(sessionId, "working"));
            send(status(sessionId, "attention"));
        };
        const heard = () => alerts.map((a) => [a.sessionId, a.kind]);

        test("a device that changed nothing gets no banner", () => {
            setupChats(chat("s1"));
            settings = DEFAULT_PHONE_ALERT_SETTINGS;
            send(request("s1"));
            send(pending({ sessionId: "s1", count: 0 }));
            endTurn("s1");
            scheduler.advance(ATTENTION_SETTLE_MS);
            expect(alerts).toEqual([]);
        });

        test("with everything off, a chat set to on tells about its request, not its turn", () => {
            setupChats(chat("s1", "on"), chat("s2"));
            settings = DEFAULT_PHONE_ALERT_SETTINGS;
            send(request("s1"));
            send(request("s2"));
            expect(heard()).toEqual([["s1", "approval"]]);
            send(pending({ sessionId: "s1", count: 0 }));
            endTurn("s1");
            scheduler.advance(ATTENTION_SETTLE_MS);
            expect(alerts).toHaveLength(1);
        });

        test("a chat set to off stays quiet with everything on", () => {
            setupChats(chat("s1", "off"), chat("s2"));
            send(request("s1"));
            send(request("s2"));
            send(pending({ sessionId: "s1", count: 0 }));
            endTurn("s1");
            scheduler.advance(ATTENTION_SETTLE_MS);
            expect(heard()).toEqual([["s2", "approval"]]);
        });

        test("Finished alone tells about ended turns, of SDK and CLI sessions", () => {
            setupChats(chat("s1"), session("c1", "codex"));
            settings = { enabled: true, requests: false, finished: true };
            endTurn("s1");
            send(status("c1", "working", { mode: "cli" }));
            send(status("c1", "attention", { mode: "cli" }));
            scheduler.advance(ATTENTION_SETTLE_MS);
            send(request("s1"));
            expect(heard()).toEqual([
                ["s1", "waiting"],
                ["c1", "waiting"],
            ]);
        });

        test("what counts for an ended turn is the chat's value once it settled", () => {
            setupChats(chat("s1"), chat("s2", "off"));
            endTurn("s1");
            endTurn("s2");
            send({
                type: MSG.TASK_UPDATED,
                payload: task("t1", "Fix login", [chat("s1", "off"), chat("s2", "on")]),
            });
            scheduler.advance(ATTENTION_SETTLE_MS);
            expect(heard()).toEqual([["s2", "waiting"]]);
        });

        test("a switch turned off during the settle time counts too", () => {
            setupChats(chat("s1"));
            endTurn("s1");
            settings = { ...EVERYTHING, finished: false };
            scheduler.advance(ATTENTION_SETTLE_MS);
            expect(alerts).toEqual([]);
        });

        test("a turn that started with notifications off is told about once they are on", () => {
            setupChats(chat("s1"));
            settings = DEFAULT_PHONE_ALERT_SETTINGS;
            send(status("s1", "working"));
            settings = EVERYTHING;
            send(status("s1", "attention"));
            scheduler.advance(ATTENTION_SETTLE_MS);
            expect(heard()).toEqual([["s1", "waiting"]]);
        });

        test("a chat that turns up after its request uses its own value", () => {
            setup({ tasks: [] });
            settings = DEFAULT_PHONE_ALERT_SETTINGS;
            send(request("s1"));
            send(request("s2"));
            store.load({ tasks: [task("t1", "Fix login", [chat("s1", "on"), chat("s2")])] });
            detector.ownersChanged();
            expect(heard()).toEqual([["s1", "approval"]]);
        });

        test("an alert showing is wanted until its switch or its chat says no", () => {
            setupChats(chat("s1"), chat("s2", "on"));
            send(request("s1"));
            send(request("s2"));
            const [first, second] = alerts;
            if (!first || !second) throw new Error("no alerts");
            expect([first, second].map(detector.wants)).toEqual([true, true]);
            settings = { ...EVERYTHING, enabled: false };
            expect([first, second].map(detector.wants)).toEqual([false, true]);
            settings = { ...EVERYTHING, requests: false };
            expect([first, second].map(detector.wants)).toEqual([false, false]);
        });
    });
});
