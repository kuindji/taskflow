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
    void useSessionStore.getState().renameTab("task:t1", "s1", "Claude");
    void useSessionStore.getState().renameTab("task:t1", "s1", "Claude");
    const sent = { sessionId: "s1", label: "Claude" };
    expect(await renames(2)).toEqual([sent, sent]);
});

test("a name that can't be saved is taken back, and the failure is reported", async () => {
    open("claude", "Claude");
    server.stop();
    const renaming = useSessionStore.getState().renameTab("task:t1", "s1", "Mine");
    const label = () => useSessionStore.getState().tabsByWorkspace["task:t1"]?.[0]?.label;
    expect(label()).toBe("Mine");
    const error = await renaming.then(
        () => null,
        (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(Error);
    expect(label()).toBe("Claude");
});

test("a name that can't be saved is taken back in the pane the tab was moved to", async () => {
    open("claude", "Claude");
    server.stop();
    const renaming = useSessionStore.getState().renameTab("task:t1", "s1", "Mine");
    useSessionStore.getState().moveTabToPane("task:t1", "task:t1:right", "s1");
    await renaming.catch(() => {});
    const { tabsByWorkspace } = useSessionStore.getState();
    expect(tabsByWorkspace["task:t1:right"]?.map((tab) => tab.label)).toEqual(["Claude"]);
});

test("two names that can't be saved give way to the saved one, not to each other", async () => {
    open("claude", "Claude");
    server.stop();
    const { renameTab } = useSessionStore.getState();
    const renaming = [renameTab("task:t1", "s1", "One"), renameTab("task:t1", "s1", "Two")];
    const results = await Promise.allSettled(renaming);
    expect(results.map((result) => result.status)).toEqual(["rejected", "rejected"]);
    expect(useSessionStore.getState().tabsByWorkspace["task:t1"]?.[0]?.label).toBe("Claude");
});

test("confirming a shell's unchanged name only locks its title", async () => {
    open("shell", "zsh");
    await useSessionStore.getState().renameTab("task:t1", "s1", "zsh");
    expect(await renames(0)).toEqual([]);
    expect(useSessionStore.getState().tabsByWorkspace["task:t1"]?.[0]?.autoTitle).toBe(false);
});
