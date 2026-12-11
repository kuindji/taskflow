import { afterEach, expect, test } from "bun:test";
import { MSG, type SimTab, type SimTabListResponse } from "@taskflow/shared";
import { closeConnection, openConnection } from "@/lib/connection-registry";
import { startTestServer, type TestServer } from "@/lib/test-ws-server";
import { resetBackend } from "./store-reset";
import { useSimTabStore } from "./sim-tab-store";
import { useSessionStore } from "./session-store";
import { rekeySimTabs } from "./sim-tab-sync";

const servers: TestServer[] = [];
const simTab = (id: string, scope: SimTab["scope"] = { kind: "task", taskId: "task-1" }): SimTab => ({
    id,
    scope,
    platform: "ios",
    label: `Sim ${id}`,
    deviceName: "iPhone 18",
    deviceTarget: `UDID-${id}`,
    deviceId: `UDID-${id}`,
    state: "ready",
    width: 440,
    height: 960,
    rotation: 0,
    createdAt: "2026-12-11T00:00:00Z",
});

async function attach(id: string, tabs: SimTab[]) {
    const server = startTestServer(id, (type) =>
        type === MSG.SIM_TABS_LIST ? ({ tabs } satisfies SimTabListResponse) : {},
    );
    servers.push(server);
    await openConnection(id, server.origin);
    await useSimTabStore.getState().fetchSimTabs(id);
    return server;
}

afterEach(() => {
    for (const id of ["a", "b", "prov", "canon"]) {
        closeConnection(id, "detach");
        resetBackend(id);
    }
    useSessionStore.setState({ tabsByWorkspace: {}, activeTabByWorkspace: {} });
    servers.splice(0).forEach((server) => server.stop());
});

test("bootstrap fetch stores simulator tabs per backend and broadcasts replace only that backend", async () => {
    const a = await attach("a", [simTab("1")]);
    await attach("b", [simTab("2")]);
    expect(useSimTabStore.getState().byBackend).toEqual({
        a: { tabs: [simTab("1")] },
        b: { tabs: [simTab("2")] },
    });

    a.broadcast(MSG.SIM_TABS_LIST, { tabs: [simTab("3")] });
    const deadline = Date.now() + 2000;
    while (useSimTabStore.getState().byBackend.a?.tabs[0]?.id !== "3") {
        if (Date.now() > deadline) throw new Error("broadcast timed out");
        await Bun.sleep(10);
    }
    expect(useSimTabStore.getState().byBackend.b?.tabs[0]?.id).toBe("2");
});

test("atomic rekey preserves an active simulator tab placed in the right split pane", async () => {
    await attach("prov", [simTab("s1", { kind: "task", taskId: "task-split" })]);

    // Move the synced tab into the right split pane and make it active there
    useSessionStore.setState({
        tabsByWorkspace: {
            "task:task-split:right": [
                {
                    id: "sim:s1",
                    type: "sim",
                    simTabId: "s1",
                    simBackendId: "prov",
                    label: "Sim s1",
                },
            ],
        },
        activeTabByWorkspace: {
            "task:task-split:right": "sim:s1",
        },
    });

    // Perform the exact atomic rekey sequence used by backend-store.ts
    useSessionStore.setState((session) => rekeySimTabs(session, "prov", "canon"));
    useSimTabStore.getState().rekeyBackend("prov", "canon");

    expect(useSimTabStore.getState().byBackend.prov).toBeUndefined();
    expect(useSimTabStore.getState().byBackend.canon?.tabs.map((t) => t.id)).toEqual(["s1"]);

    const rightTabs = useSessionStore.getState().tabsByWorkspace["task:task-split:right"];
    expect(rightTabs).toHaveLength(1);
    expect(rightTabs?.[0]?.simBackendId).toBe("canon");
    expect(useSessionStore.getState().activeTabByWorkspace["task:task-split:right"]).toBe("sim:s1");
    expect(useSessionStore.getState().tabsByWorkspace["task:task-split"]).toBeUndefined();
});
