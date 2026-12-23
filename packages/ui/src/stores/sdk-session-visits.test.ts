import { afterEach, beforeEach, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { createStore, type StoreApi } from "zustand";
import { makeSdkSessionKey, useSdkSessionStore, type SdkSessionState } from "@taskflow/session-ui";
import {
    displaySessionStatus,
    MSG,
    type SessionStatus,
    type UnseenOutcome,
} from "@taskflow/shared";
import { notifyBackendReady } from "@/lib/backend-ready";
import { closeConnection, openConnection } from "@/lib/connection-registry";
import { registerOverlay, useOverlayRef } from "@/lib/overlay-registry";
import { stubGhostAnimation } from "@/lib/test-exit-ghost";
import { startTestServer, type TestServer } from "@/lib/test-ws-server";
import { initSdkSessionVisits, registerRenderedSdkSession } from "./sdk-session-visits";
import type { PendingRequests } from "./session-helpers";
import { resetBackend } from "./store-reset";

const BACKEND = "visits";

interface TestState {
    sessionStatus: Partial<Record<string, SessionStatus>>;
    sdkOutcomes: Record<string, UnseenOutcome>;
    pendingRequestsBySession: Record<string, PendingRequests>;
}

let store: StoreApi<TestState>;
let server: TestServer;
let focusListener: ((focused: boolean) => void) | null = null;
const cleanups: (() => void)[] = [];
const realHasFocus = document.hasFocus.bind(document);

function setFocusSeed(focused: boolean): void {
    document.hasFocus = () => focused;
}

function init(): void {
    Object.defineProperty(window, "taskflow", {
        configurable: true,
        value: {
            onWindowFocusChanged(callback: (focused: boolean) => void) {
                focusListener = callback;
                return () => {
                    focusListener = null;
                };
            },
        },
    });
    cleanups.push(initSdkSessionVisits(store));
}

/** The session-ui transcript for a session: connected, and syncing or settled. */
function setTranscript(sessionId: string, syncing: boolean): void {
    const transcript: SdkSessionState = {
        backendId: BACKEND,
        sessionId,
        connectionState: "ready",
        syncing,
        generation: "g1",
        snapshotEpoch: 1,
        lastSequence: 0,
        hasMoreHistory: false,
        loadingHistory: false,
        snapshotMeta: { state: "idle", turnStatus: null, activeTurnId: null },
        itemOrder: [],
        itemsById: {},
        itemDetailLoading: {},
        fileSearchFullOutputByItemId: {},
        fileSearchStreamOutputByItemId: {},
        pendingRequests: [],
        openSecretRequests: [],
        queuedPrompts: [],
        queueHeld: false,
        queueRevision: 0,
        optimisticQueuedPrompts: [],
    };
    useSdkSessionStore.setState((s) => ({
        sessions: { ...s.sessions, [makeSdkSessionKey(BACKEND, sessionId)]: transcript },
    }));
}

function render(sessionId: string, opts: { syncing?: boolean } = {}): () => void {
    setTranscript(sessionId, opts.syncing ?? false);
    const dispose = registerRenderedSdkSession(BACKEND, sessionId);
    cleanups.push(dispose);
    return dispose;
}

function setSession(
    sessionId: string,
    status: SessionStatus | null,
    outcome: string | null,
    at: string | null = null,
): void {
    store.setState((s) => {
        const { [sessionId]: _status, ...sessionStatus } = s.sessionStatus;
        const { [sessionId]: _outcome, ...sdkOutcomes } = s.sdkOutcomes;
        return {
            sessionStatus: status ? { ...sessionStatus, [sessionId]: status } : sessionStatus,
            sdkOutcomes: outcome
                ? { ...sdkOutcomes, [sessionId]: { id: outcome, at } }
                : sdkOutcomes,
        };
    });
}

function visits(): unknown[] {
    return server.received
        .filter((req) => req.type === MSG.SDK_SESSION_VISIT)
        .map((req) => req.payload);
}

async function waitForVisits(count: number): Promise<void> {
    const deadline = Date.now() + 2000;
    while (visits().length < count) {
        if (Date.now() > deadline)
            throw new Error(`expected ${count} visits, got ${visits().length}`);
        await Bun.sleep(5);
    }
    // Anything sent by mistake arrives in the meantime too.
    await Bun.sleep(30);
}

beforeEach(async () => {
    store = createStore<TestState>()(() => ({
        sessionStatus: {},
        sdkOutcomes: {},
        pendingRequestsBySession: {},
    }));
    server = startTestServer(BACKEND, (type) =>
        type === MSG.SDK_SESSION_VISIT ? { ok: true } : {},
    );
    await openConnection(BACKEND, server.origin);
    setFocusSeed(true);
});

afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
    closeConnection(BACKEND, "detach");
    resetBackend(BACKEND);
    server.stop();
    document.hasFocus = realHasFocus;
    Reflect.deleteProperty(window, "taskflow");
    focusListener = null;
    useSdkSessionStore.setState({ sessions: {} });
});

test("a pane still resyncing its old transcript holds the visit until the sync lands", async () => {
    init();
    setSession("s1", "attention", "o1");
    render("s1", { syncing: true });
    await Bun.sleep(40);
    expect(visits()).toEqual([]);
    setTranscript("s1", false);
    await waitForVisits(1);
    expect(visits()).toEqual([{ sessionId: "s1", outcome: "o1" }]);
});

test("a rendered session's outcome is visited once and its status is left to the backend", async () => {
    init();
    setSession("s1", "attention", "o1");
    render("s1");
    await waitForVisits(1);
    expect(visits()).toEqual([{ sessionId: "s1", outcome: "o1" }]);
    expect(store.getState().sessionStatus.s1).toBe("attention");
    expect(store.getState().sdkOutcomes.s1?.id).toBe("o1");

    // A later status change for the same outcome sends nothing.
    setSession("s1", "working", "o1");
    setSession("s1", "attention", "o1");
    await waitForVisits(1);
    expect(visits()).toHaveLength(1);

    // A new outcome gets its own visit.
    setSession("s1", "attention", "o2");
    await waitForVisits(2);
    expect(visits()).toEqual([
        { sessionId: "s1", outcome: "o1" },
        { sessionId: "s1", outcome: "o2" },
    ]);
});

test("an outcome whose time arrives later is not visited again", async () => {
    init();
    setSession("s1", "attention", "o1");
    render("s1");
    await waitForVisits(1);

    setSession("s1", "attention", "o1", "2026-12-23T10:00:00.000Z");
    await waitForVisits(1);
    expect(visits()).toEqual([{ sessionId: "s1", outcome: "o1" }]);
});

test("no visit for a session that is not rendered or has no outcome", async () => {
    init();
    setSession("hidden", "attention", "o1");
    setSession("idle", "working", null);
    const dispose = render("idle");
    await waitForVisits(0);
    expect(visits()).toEqual([]);

    // Unmounted: the outcome arriving later is not visited.
    dispose();
    setSession("idle", "attention", "o2");
    await waitForVisits(0);
    expect(visits()).toEqual([]);
});

test("an unfocused window sends nothing until focus is gained", async () => {
    init();
    focusListener?.(false);
    setSession("s1", "attention", "o1");
    render("s1");
    await waitForVisits(0);
    expect(visits()).toEqual([]);

    focusListener?.(true);
    await waitForVisits(1);
    expect(visits()).toEqual([{ sessionId: "s1", outcome: "o1" }]);
});

test("a reload in an unfocused window sends nothing until focus is gained", async () => {
    setFocusSeed(false);
    init();
    setSession("s1", "attention", "o1");
    render("s1");
    await waitForVisits(0);
    expect(visits()).toEqual([]);

    focusListener?.(true);
    await waitForVisits(1);
    expect(visits()).toEqual([{ sessionId: "s1", outcome: "o1" }]);
});

test("without the Electron bridge, a blurred page sends nothing until it is focused", async () => {
    setFocusSeed(true);
    cleanups.push(initSdkSessionVisits(store));
    setFocusSeed(false);
    window.dispatchEvent(new Event("blur"));
    setSession("s1", "attention", "o1");
    render("s1");
    await waitForVisits(0);
    expect(visits()).toEqual([]);

    setFocusSeed(true);
    window.dispatchEvent(new Event("focus"));
    await waitForVisits(1);
    expect(visits()).toEqual([{ sessionId: "s1", outcome: "o1" }]);
});

test("an open dialog overlay holds the visit until it closes", async () => {
    init();
    const dialog = document.createElement("div");
    document.body.appendChild(dialog);
    const unregister = registerOverlay(dialog);
    try {
        setSession("s1", "attention", "o1");
        render("s1");
        await waitForVisits(0);
        expect(visits()).toEqual([]);

        unregister();
        await waitForVisits(1);
        expect(visits()).toEqual([{ sessionId: "s1", outcome: "o1" }]);
    } finally {
        unregister();
        dialog.remove();
    }
});

test("a turn that finishes while viewed is visited straight away", async () => {
    init();
    setSession("s1", "working", null);
    const dispose = render("s1");
    setSession("s1", "attention", "o2");
    // The store change itself sent it: unmounting and losing focus right after changes nothing.
    dispose();
    focusListener?.(false);
    await waitForVisits(1);
    expect(visits()).toEqual([{ sessionId: "s1", outcome: "o2" }]);
});

test("a rejected visit is retried on the next backend ready, not on store changes", async () => {
    init();
    // The machine is gone, so the request is rejected.
    closeConnection(BACKEND, "detach");
    setSession("s1", "attention", "o1");
    render("s1");
    await Bun.sleep(20);
    setSession("s1", "working", "o1");
    setSession("s1", "attention", "o1");

    await openConnection(BACKEND, server.origin);
    setSession("s1", "working", "o1");
    await waitForVisits(0);
    expect(visits()).toEqual([]);

    notifyBackendReady(BACKEND);
    await waitForVisits(1);
    expect(visits()).toEqual([{ sessionId: "s1", outcome: "o1" }]);
});

test("an already-sent outcome brought back by a stale list is sent again after backend ready", async () => {
    init();
    setSession("s1", "attention", "o1");
    render("s1");
    await waitForVisits(1);

    // The clear never reached this window (say, across a reconnect) and a stale list keeps
    // o1: the store does not change, so nothing evicts the key and only ready resends.
    setSession("s1", "attention", "o1");
    await waitForVisits(1);
    expect(visits()).toHaveLength(1);

    notifyBackendReady(BACKEND);
    await waitForVisits(2);
    expect(visits()).toEqual([
        { sessionId: "s1", outcome: "o1" },
        { sessionId: "s1", outcome: "o1" },
    ]);
});

test("a clear, then a stale list bringing the outcome back, sends the visit again", async () => {
    init();
    setSession("s1", "attention", "o1");
    render("s1");
    await waitForVisits(1);

    setSession("s1", null, null);
    setSession("s1", "attention", "o1");
    await waitForVisits(2);
    expect(visits()).toEqual([
        { sessionId: "s1", outcome: "o1" },
        { sessionId: "s1", outcome: "o1" },
    ]);
});

test("an older backend sends no outcomes, so no visits go out", async () => {
    init();
    store.setState({
        sessionStatus: { s1: "attention", s2: "attention" },
        pendingRequestsBySession: {
            s1: { backendId: BACKEND, count: 1, kind: null, since: null },
        },
    });
    render("s1");
    render("s2");
    notifyBackendReady(BACKEND);
    focusListener?.(true);
    await waitForVisits(0);
    expect(visits()).toEqual([]);
    const { sessionStatus, pendingRequestsBySession } = store.getState();
    expect(
        displaySessionStatus(sessionStatus.s1, "sdk", pendingRequestsBySession.s1?.count ?? 0),
    ).toBe("input");
});
test("a menu's closing fade holds the visit until its copy is gone", async () => {
    cleanups.push(stubGhostAnimation());
    function Overlay() {
        return createElement("div", { ref: useOverlayRef<HTMLDivElement>() });
    }
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    cleanups.push(() => container.remove());
    flushSync(() => root.render(createElement(Overlay)));

    init();
    render("s1");
    setSession("s1", "attention", "o1");
    flushSync(() => root.unmount());
    await Bun.sleep(40);
    expect(visits()).toEqual([]);
    const ghost = document.querySelector("[data-exit-ghost]");
    expect(ghost).not.toBeNull();
    ghost?.dispatchEvent(new Event("animationend"));
    await waitForVisits(1);
    expect(visits()).toEqual([{ sessionId: "s1", outcome: "o1" }]);
});
