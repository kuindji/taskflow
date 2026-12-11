import { describe, expect, test } from "bun:test";
import type { SimTab, SimTabScope } from "@taskflow/shared";
import { dropForeignMasterSimTabs, rekeySimTabs, syncSimTabs } from "./sim-tab-sync";
import type { WorkspaceTabState } from "./registry-tab-sync";

const makeTab = (id: string, scope: SimTabScope = { kind: "task", taskId: "t1" }): SimTab => ({
    id,
    scope,
    platform: "ios",
    label: `iPhone ${id}`,
    deviceName: `iPhone ${id}`,
    deviceTarget: `UDID-${id}`,
    deviceId: `UDID-${id}`,
    state: "ready",
    width: 440,
    height: 960,
    rotation: 0,
    createdAt: "2026-12-11T00:00:00Z",
});

const keyFor = (scope: SimTabScope): string | null =>
    scope.kind === "task"
        ? `task:${scope.taskId}`
        : scope.kind === "project"
          ? `project:${scope.projectId}`
          : "master";

describe("sim-tab-sync", () => {
    test("places new agent sim tabs, activates them, and scopes removals strictly to the owning backend", () => {
        let state: WorkspaceTabState = { tabsByWorkspace: {}, activeTabByWorkspace: {} };

        state = syncSimTabs(state, {
            tabs: [makeTab("a1")],
            workspaceKeyFor: keyFor,
            knownIds: new Set(),
            initial: false,
            backendId: "backend-a",
        });
        expect(state.tabsByWorkspace["task:t1"]?.[0]).toMatchObject({
            id: "sim:a1",
            type: "sim",
            simTabId: "a1",
            simBackendId: "backend-a",
        });
        expect(state.activeTabByWorkspace["task:t1"]).toBe("sim:a1");

        // Second backend adds a sim tab in the same workspace
        state = syncSimTabs(state, {
            tabs: [makeTab("b1")],
            workspaceKeyFor: keyFor,
            knownIds: new Set(),
            initial: false,
            backendId: "backend-b",
        });
        expect(state.tabsByWorkspace["task:t1"]?.map((t) => t.id)).toEqual(["sim:a1", "sim:b1"]);

        // Detaching backend-a removes only a1, leaving b1 untouched
        state = syncSimTabs(state, {
            tabs: [],
            workspaceKeyFor: keyFor,
            knownIds: new Set(["a1"]),
            initial: false,
            backendId: "backend-a",
        });
        expect(state.tabsByWorkspace["task:t1"]?.map((t) => t.id)).toEqual(["sim:b1"]);
    });

    test("rekeySimTabs and dropForeignMasterSimTabs preserve split panes and clean master tabs on primary switch", () => {
        const initial: WorkspaceTabState = {
            tabsByWorkspace: {
                "master:right": [
                    { id: "sim:m1", type: "sim", simTabId: "m1", simBackendId: "old", label: "Old" },
                    { id: "sim:m2", type: "sim", simTabId: "m2", simBackendId: "new", label: "New" },
                ],
            },
            activeTabByWorkspace: { "master:right": "sim:m1" },
        };

        const dropped = dropForeignMasterSimTabs(initial, "new");
        expect(dropped.tabsByWorkspace["master:right"]?.map((t) => t.id)).toEqual(["sim:m2"]);
        expect(dropped.activeTabByWorkspace["master:right"]).toBe("sim:m2");

        const rekeyed = rekeySimTabs(dropped, "new", "canonical");
        expect(rekeyed.tabsByWorkspace["master:right"]?.[0]?.simBackendId).toBe("canonical");
    });
});
