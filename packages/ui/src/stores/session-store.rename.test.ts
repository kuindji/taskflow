import { afterEach, beforeEach, expect, test } from "bun:test";
import { MSG } from "@taskflow/shared";
import { closeConnection, openConnection } from "@/lib/connection-registry";
import { startTestServer, type TestServer } from "@/lib/test-ws-server";
import { noteSessionBackend } from "./session-activity";
import { useSessionStore, type Tab } from "./session-store";
import { resetBackend } from "./store-reset";

const BACKEND = "rename-backend";
let server: TestServer;

beforeEach(async () => {
    server = startTestServer(BACKEND);
    await openConnection(BACKEND, server.origin);
});

afterEach(() => {
    closeConnection(BACKEND, "detach");
    resetBackend(BACKEND);
    server.stop();
    useSessionStore.setState({ tabsByWorkspace: {}, activeTabByWorkspace: {} });
});

function open(type: Tab["type"], label: string): void {
    noteSessionBackend("s1", BACKEND);
    useSessionStore.setState({
        tabsByWorkspace: { "task:t1": [{ id: "s1", type, label, sessionId: "s1" }] },
    });
}

async function renames(count: number): Promise<unknown[]> {
    const sent = () => server.received.filter((r) => r.type === MSG.SESSION_RENAME);
    const deadline = Date.now() + (count > 0 ? 2000 : 50);
    while (sent().length < Math.max(count, 1) && Date.now() < deadline) await Bun.sleep(5);
    return sent().map((r) => r.payload);
}

test("confirming a chat's unchanged name reaches the backend, each time", async () => {
    open("claude", "Claude");
    useSessionStore.getState().renameTab("task:t1", "s1", "Claude");
    useSessionStore.getState().renameTab("task:t1", "s1", "Claude");
    const sent = { sessionId: "s1", label: "Claude" };
    expect(await renames(2)).toEqual([sent, sent]);
});

test("confirming a shell's unchanged name only locks its title", async () => {
    open("shell", "zsh");
    useSessionStore.getState().renameTab("task:t1", "s1", "zsh");
    expect(await renames(0)).toEqual([]);
    expect(useSessionStore.getState().tabsByWorkspace["task:t1"]?.[0]?.autoTitle).toBe(false);
});
