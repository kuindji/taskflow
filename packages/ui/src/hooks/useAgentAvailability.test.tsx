import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MSG } from "@taskflow/shared";
import type { AgentListResponse } from "@taskflow/shared";
import { closeConnection, openConnection, sendRequest } from "@/lib/connection-registry";
import { startTestServer, type TestServer } from "@/lib/test-ws-server";
import { resetBackend } from "@/stores/store-reset";
import { useAgentAvailability } from "./useAgentAvailability";

const BACKEND = "agent-availability";
let server: TestServer;
let answer: () => unknown = () => ({ agents: [] });
let unmount = () => {};

function codex(version: string): AgentListResponse {
    return { agents: [{ type: "codex", available: true, path: "/bin/codex", version }] };
}

beforeAll(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    server = startTestServer(BACKEND, (type) => (type === MSG.AGENTS_LIST ? answer() : {}));
});

afterEach(() => {
    unmount();
    closeConnection(BACKEND, "detach");
    resetBackend(BACKEND);
});

afterAll(() => server.stop());

/** Each tick is its own `act`, so React commits what arrived before the next check. */
async function waitUntil(check: () => boolean): Promise<void> {
    const deadline = Date.now() + 3000;
    while (!check()) {
        if (Date.now() > deadline) throw new Error("Timed out");
        await act(async () => {
            await Bun.sleep(10);
        });
    }
}

/** Renders the hook; returns what it shows. */
async function mountProbe(): Promise<() => string | null> {
    await openConnection(BACKEND, server.origin);
    function Probe() {
        return <>{useAgentAvailability(BACKEND).map((agent) => agent.version)}</>;
    }
    const container = document.createElement("div");
    const root = createRoot(container);
    unmount = () => act(() => root.unmount());
    await act(async () => root.render(<Probe />));
    return () => container.textContent;
}

test("a broadcast list updates a mounted hook", async () => {
    answer = () => codex("1.0.0");
    const shown = await mountProbe();
    await waitUntil(() => shown() === "1.0.0");

    server.broadcast(MSG.AGENTS_LIST, codex("2.0.0"));
    await waitUntil(() => shown() === "2.0.0");

    expect(shown()).toBe("2.0.0");
});

test("a fetch that started before a broadcast changes nothing when it answers", async () => {
    const fetches: ((response: AgentListResponse) => void)[] = [];
    answer = () => new Promise<AgentListResponse>((resolve) => fetches.push(resolve));
    const shown = await mountProbe();
    await waitUntil(() => fetches.length === 1);

    server.broadcast(MSG.AGENTS_LIST, codex("2.0.0"));
    await waitUntil(() => shown() === "2.0.0");
    fetches[0]?.(codex("1.0.0"));
    // Answers arrive in order: after this one, the older list was handled.
    await act(async () => {
        await sendRequest(BACKEND, "marker", {});
    });

    expect(shown()).toBe("2.0.0");
});
