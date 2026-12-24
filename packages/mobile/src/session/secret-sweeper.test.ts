import { afterEach, expect, test } from "bun:test";
import { useMobileStore } from "@taskflow/mobile-core";
import { makeSdkSessionKey } from "@taskflow/session-ui/core";
import type { Project, SessionRef } from "@taskflow/shared";

// The stores must load with the React the component tests render with: all files share one process.
import "../lib/test-react";
import { createSecretSweeper } from "./secret-sweeper";
import { sessionUi } from "./session-ui-store";

const KEY = makeSdkSessionKey("b1", "s1");

const disposals: (() => void)[] = [];

afterEach(() => {
    for (const dispose of disposals.splice(0)) dispose();
    useMobileStore.getState().reset();
    sessionUi.clearAll();
});

/** The machine's data: chat `s1` in this state (null: gone), with this many open requests. */
function machine(state: SessionRef["state"] | null, count = 0): void {
    const ref: SessionRef = {
        id: "s1",
        type: "claude",
        mode: "sdk",
        label: "Chat",
        createdAt: "2026-01-01T00:00:00Z",
        instance: "main",
        ...(state ? { state } : {}),
    };
    useMobileStore.setState({
        initialLoaded: true,
        projects: [
            { id: "p1", name: "P", sessions: state === null ? [] : [ref] } as unknown as Project,
        ],
        pendingCountsBySession: count > 0 ? { s1: count } : {},
    });
}

function sweeper(isConnected = () => true) {
    const timers = new Map<object, () => void>();
    const made = createSecretSweeper({
        backendId: "b1",
        isConnected,
        schedule: (run) => {
            const id = {};
            timers.set(id, run);
            return () => timers.delete(id);
        },
    });
    disposals.push(made.dispose);
    return {
        ...made,
        timers,
        wait: () => {
            for (const [id, run] of [...timers]) {
                timers.delete(id);
                run();
            }
        },
    };
}

const type = () => sessionUi.typeSecret(KEY, "k:pending", "value", "made-up");
const typed = () => sessionUi.getSecret(KEY, "k:pending").draft.value;

test("a request settled while its chat isn't shown takes the typed key with it", () => {
    type();
    machine("live");
    const { requestsChanged, wait } = sweeper();
    requestsChanged();
    expect(typed()).toBe("made-up");
    wait();
    expect(typed()).toBeUndefined();
});

test("a chat closed while the phone was offline takes the typed key with it", () => {
    type();
    machine(null);
    const { requestsChanged, wait } = sweeper();
    requestsChanged();
    wait();
    expect(typed()).toBeUndefined();
});

test("the key stays while a request is open", () => {
    type();
    machine("live", 1);
    const { requestsChanged, wait } = sweeper();
    requestsChanged();
    wait();
    expect(typed()).toBe("made-up");
});

test("the key stays in a chat that only stopped: its card comes back with Resume", () => {
    type();
    // The machine reports no open requests before it says that the chat was interrupted.
    machine("live");
    const { requestsChanged, wait } = sweeper();
    requestsChanged();
    machine("interrupted");
    wait();
    expect(typed()).toBe("made-up");
    machine("resuming");
    requestsChanged();
    wait();
    expect(typed()).toBe("made-up");
});

test("nothing is decided without a connection or before the machine's data is here", () => {
    type();
    machine("live");
    const offline = sweeper(() => false);
    offline.requestsChanged();
    offline.wait();
    expect(typed()).toBe("made-up");
    useMobileStore.setState({ initialLoaded: false });
    const loading = sweeper();
    loading.requestsChanged();
    loading.wait();
    useMobileStore.setState({ initialLoaded: true, loadError: "offline" });
    loading.requestsChanged();
    loading.wait();
    expect(typed()).toBe("made-up");
});

test("each report of open requests starts the wait anew: the chat may be stopping", () => {
    type();
    machine("live", 1);
    const { requestsChanged, timers } = sweeper();
    requestsChanged();
    const [first] = timers.keys();
    machine("live");
    requestsChanged();
    expect(timers.size).toBe(1);
    expect(timers.has(first)).toBe(false);
});

test("a chat that is gone from the lists takes the typed key with it", () => {
    type();
    machine("live", 1);
    const { timers, wait } = sweeper();
    machine(null);
    const [first] = timers.keys();
    expect(typed()).toBe("made-up");
    // Another change doesn't put off the check that is already due.
    machine(null);
    expect([...timers.keys()]).toEqual([first]);
    wait();
    expect(typed()).toBeUndefined();
});

test("the key stays in a chat of the master workspace until it is gone from there", () => {
    type();
    machine("live", 1);
    const [chat] = useMobileStore.getState().projects[0].sessions;
    useMobileStore.setState({ projects: [], masterSessions: [chat] });
    const { timers, requestsChanged, wait } = sweeper();
    requestsChanged();
    wait();
    expect(typed()).toBe("made-up");
    expect(timers.size).toBe(0);
    useMobileStore.setState({ masterSessions: [] });
    wait();
    expect(typed()).toBeUndefined();
});

test("a finished load is followed by a check", () => {
    type();
    machine("live");
    useMobileStore.setState({ loading: true });
    const { timers, wait } = sweeper();
    expect(timers.size).toBe(0);
    useMobileStore.setState({ loading: false });
    wait();
    expect(typed()).toBeUndefined();
});

test("several requests make one check, and none is left after dispose", () => {
    type();
    machine("live");
    const { requestsChanged, dispose, timers } = sweeper();
    requestsChanged();
    requestsChanged();
    expect(timers.size).toBe(1);
    dispose();
    expect(timers.size).toBe(0);
    machine(null);
    expect(timers.size).toBe(0);
});
