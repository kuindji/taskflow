import { afterEach, expect, test } from "bun:test";
import { useMobileStore } from "@taskflow/mobile-core";
import { makeSdkSessionKey } from "@taskflow/session-ui/core";
import type { Project, SessionRef } from "@taskflow/shared";

// The stores must load with the React the component tests render with: all files share one process.
import "../lib/test-react";
import { createSecretSweeper } from "./secret-sweeper";
import { sessionUi } from "./session-ui-store";

const KEY = makeSdkSessionKey("b1", "s1");

afterEach(() => {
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
    const timers = new Set<() => void>();
    const made = createSecretSweeper({
        backendId: "b1",
        isConnected,
        schedule: (run) => {
            timers.add(run);
            return () => timers.delete(run);
        },
    });
    return {
        ...made,
        timers,
        wait: () => {
            for (const run of [...timers]) {
                timers.delete(run);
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
    const { request, wait } = sweeper();
    request();
    expect(typed()).toBe("made-up");
    wait();
    expect(typed()).toBeUndefined();
});

test("a chat closed while the phone was offline takes the typed key with it", () => {
    type();
    machine(null);
    const { request, wait } = sweeper();
    request();
    wait();
    expect(typed()).toBeUndefined();
});

test("the key stays while a request is open", () => {
    type();
    machine("live", 1);
    const { request, wait } = sweeper();
    request();
    wait();
    expect(typed()).toBe("made-up");
});

test("the key stays in a chat that only stopped: its card comes back with Resume", () => {
    type();
    // The machine reports no open requests before it says that the chat was interrupted.
    machine("live");
    const { request, wait } = sweeper();
    request();
    machine("interrupted");
    wait();
    expect(typed()).toBe("made-up");
    machine("resuming");
    request();
    wait();
    expect(typed()).toBe("made-up");
});

test("nothing is decided without a connection or before the machine's data is here", () => {
    type();
    machine("live");
    const offline = sweeper(() => false);
    offline.request();
    offline.wait();
    expect(typed()).toBe("made-up");
    useMobileStore.setState({ initialLoaded: false });
    const loading = sweeper();
    loading.request();
    loading.wait();
    useMobileStore.setState({ initialLoaded: true, loadError: "offline" });
    loading.request();
    loading.wait();
    expect(typed()).toBe("made-up");
});

test("several requests make one check, and none is left after dispose", () => {
    type();
    machine("live");
    const { request, dispose, timers } = sweeper();
    request();
    request();
    expect(timers.size).toBe(1);
    dispose();
    expect(timers.size).toBe(0);
});
