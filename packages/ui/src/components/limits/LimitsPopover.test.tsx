import { afterEach, describe, expect, test } from "bun:test";
import { act, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { MSG } from "@taskflow/shared";
import type { AppSettings, UsageLimitAccount, UsageLimitsResponse } from "@taskflow/shared";
import { notifyBackendReady } from "@/lib/backend-ready";
import { closeConnection, onPrimaryStatusChange, openConnection } from "@/lib/connection-registry";
import { startTestServer, type TestServer } from "@/lib/test-ws-server";
import { WsContext } from "@/providers/ws-context";
import { setPrimaryBackend, useBackendStore } from "@/stores/backend-store";
import { resetBackend } from "@/stores/store-reset";
import { useSettingsStore } from "@/stores/settings-store";
import { useUsageLimitsStore } from "@/stores/usage-limits-store";
import { LimitsButton } from "./LimitsPopover";

// @ts-expect-error react act env flag, no upstream type for this global
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const UNREACHABLE = "Can't reach this machine.";
const originalFetch = useUsageLimitsStore.getState().fetchUsageLimits;
const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
    act(() => {
        for (const id of ["a", "b"]) {
            closeConnection(id, "detach");
            resetBackend(id);
        }
        useBackendStore.setState({ primaryId: null });
        useUsageLimitsStore.setState({ fetchUsageLimits: originalFetch });
        useSettingsStore.setState({ byBackend: {} });
    });
});

function account(label: string): UsageLimitAccount {
    return {
        id: `claude:${label}`,
        agent: "claude",
        label,
        plan: null,
        weekly: { usedPercent: 32, resetsAt: null, windowMinutes: 10_080 },
        readAt: new Date(new Date().setHours(16, 18, 0, 0)).toISOString(),
        error: null,
    };
}

interface HeldBackend {
    server: TestServer;
    requests(): number;
    answer(labels: string[]): void;
    /** Answers with an error; the socket stays open. */
    fail(): void;
}

/** A backend whose answers wait until the test gives them. */
async function attach(backendId: string): Promise<HeldBackend> {
    const waiting: PromiseWithResolvers<UsageLimitsResponse>[] = [];
    const server = startTestServer(backendId, (type) => {
        if (type !== MSG.USAGE_LIMITS_GET) return {};
        const held = Promise.withResolvers<UsageLimitsResponse>();
        waiting.push(held);
        return held.promise;
    });
    cleanups.push(() => server.stop());
    await openConnection(backendId, server.origin);
    return {
        server,
        requests: () => server.received.filter((r) => r.type === MSG.USAGE_LIMITS_GET).length,
        answer: (labels) => waiting.shift()?.resolve({ accounts: labels.map(account) }),
        fail: () => waiting.shift()?.reject(new Error("No handler for message type")),
    };
}

async function until(predicate: () => boolean): Promise<void> {
    const deadline = Date.now() + 2000;
    while (!predicate()) {
        if (Date.now() > deadline) throw new Error(`timed out; the page says: ${text()}`);
        await act(() => new Promise<void>((resolve) => setTimeout(resolve, 5)));
    }
}

/** Long enough for a request or an answer on a local socket to land. */
async function settle(): Promise<void> {
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));
}

/** The popover renders in a portal, so the page is what the user reads. */
function text(): string {
    return document.body.textContent ?? "";
}

async function refresh(): Promise<void> {
    const button = document.querySelector<HTMLButtonElement>('[aria-label="Refresh limits"]');
    if (!button) throw new Error("no refresh button");
    await act(async () => button.click());
}

/** Primary's connection, as WebSocketProvider hands it to the app. */
function Harness() {
    const [connected, setConnected] = useState(false);
    useEffect(() => onPrimaryStatusChange((status) => setConnected(status.connected)), []);
    return (
        <WsContext.Provider value={{ connected, error: null }}>
            <LimitsButton />
        </WsContext.Provider>
    );
}

function mount(): void {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => root.render(<Harness />));
    cleanups.unshift(() => {
        act(() => root.unmount());
        container.remove();
    });
}

/** Clicks the sidebar button, which opens the popover and closes it again. */
function toggle(): void {
    const button = document.querySelector<HTMLButtonElement>('[aria-label="Limits"]');
    if (!button) throw new Error("no limits button");
    act(() => button.click());
}

function open(): void {
    mount();
    toggle();
}

/** Opens the popover on "a" with one row showing. */
async function openWithRows(): Promise<HeldBackend> {
    const a = await attach("a");
    act(() => setPrimaryBackend("a"));
    open();
    await until(() => a.requests() === 1);
    a.answer(["Work"]);
    await until(() => text().includes("32%"));
    return a;
}

describe("LimitsPopover", () => {
    test("asks for readings when it opens, not before", async () => {
        const a = await attach("a");
        act(() => setPrimaryBackend("a"));
        mount();
        act(() => notifyBackendReady("a"));
        await settle();
        expect(a.requests()).toBe(0);

        toggle();
        await until(() => a.requests() === 1);
        expect(text()).toContain("Reading limits…");

        a.answer(["Work"]);
        await until(() => text().includes("Work"));
        expect(text()).not.toContain("Reading limits…");

        toggle();
        expect(text()).not.toContain("Work");
        act(() => notifyBackendReady("a"));
        await settle();
        expect(a.requests()).toBe(1);
    });

    test("no supported agent and no machine each say so", async () => {
        const a = await attach("a");
        open();
        expect(text()).toContain(UNREACHABLE);

        act(() => setPrimaryBackend("a"));
        await until(() => a.requests() === 1);
        a.answer([]);
        await until(() =>
            text().includes("Install and sign in to Claude, Codex or Antigravity to see limits."),
        );
        expect(text()).not.toContain(UNREACHABLE);
    });

    test("a machine switch while a fetch runs loads the new one, and the old answer never shows", async () => {
        const a = await attach("a");
        const b = await attach("b");
        act(() => setPrimaryBackend("a"));
        open();
        await until(() => a.requests() === 1);

        act(() => setPrimaryBackend("b"));
        await until(() => b.requests() === 1);
        a.answer(["From A"]);
        await settle();
        expect(text()).not.toContain("From A");
        expect(text()).toContain("Reading limits…");

        b.answer(["From B"]);
        await until(() => text().includes("From B"));
    });

    test("another machine's rows are never drawn, not even before the new fetch starts", async () => {
        await openWithRows();
        await attach("b");
        // Holds the store on A's rows, as it is in the render before the fetch starts.
        act(() => useUsageLimitsStore.setState({ fetchUsageLimits: async () => {} }));
        act(() => setPrimaryBackend("b"));

        expect(useUsageLimitsStore.getState().backendId).toBe("a");
        expect(text()).not.toContain("Work");
        expect(text()).toContain("Reading limits…");
    });

    test("an account moved to another folder loses its old reading and is read again", async () => {
        const a = await attach("a");
        const withHome = (homeDir: string) => () =>
            useSettingsStore.setState({
                byBackend: {
                    a: {
                        claude: { accounts: [{ id: "work", name: "Work", homeDir }] },
                    } as unknown as AppSettings,
                },
            });
        act(withHome("/old"));
        act(() => setPrimaryBackend("a"));
        open();
        await until(() => a.requests() === 1);
        // The test rows' ids are "claude:<label>".
        a.answer(["work", "Other"]);
        await until(() => text().includes("work"));

        act(withHome("/old"));
        await settle();
        expect(a.requests()).toBe(1);
        expect(text()).toContain("work");

        act(withHome("/new"));
        expect(text()).not.toContain("work");
        expect(text()).toContain("Other");
        await until(() => a.requests() === 2);
        a.fail();
        await until(() => text().includes(UNREACHABLE));
        expect(text()).not.toContain("work");
        expect(text()).toContain("Other");
    });

    test("a failed first read says the machine can't be reached", async () => {
        const a = await attach("a");
        act(() => setPrimaryBackend("a"));
        open();
        await until(() => a.requests() === 1);
        a.fail();

        await until(() => text().includes(UNREACHABLE));
        expect(text()).not.toContain("Reading limits…");
    });

    test("a failed refresh keeps the rows under the line", async () => {
        const a = await openWithRows();
        await refresh();
        await until(() => a.requests() === 2);
        expect(text()).not.toContain(UNREACHABLE);
        a.fail();

        await until(() => text().includes(UNREACHABLE));
        expect(text().indexOf(UNREACHABLE)).toBeLessThan(text().indexOf("Work"));
        expect(text()).toContain("as of 16:18");
    });

    test("the line shows while the machine is offline, and its ready event reloads", async () => {
        const a = await openWithRows();
        await act(async () => closeConnection("a", "detach"));
        await until(() => text().includes(UNREACHABLE));
        expect(text()).toContain("Work");
        // The failed refresh leaves an error that only a new reading removes.
        await refresh();

        await act(() => openConnection("a", a.server.origin));
        act(() => setPrimaryBackend("a"));
        expect(text()).toContain(UNREACHABLE);
        act(() => notifyBackendReady("a"));
        await until(() => a.requests() === 2);
        a.answer(["Work"]);

        await until(() => !text().includes(UNREACHABLE));
        expect(text()).toContain("Work");
    });
});
