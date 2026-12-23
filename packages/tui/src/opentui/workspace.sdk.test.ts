import { afterEach, describe, expect, it } from "bun:test";
import { CliRenderEvents } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";
import { MSG } from "@taskflow/shared";
import type { ActionDefinition, SessionRef } from "@taskflow/shared";
import { ActionRunner } from "../sessions/action-runner";
import { SessionController, type ControllerBridge } from "../sessions/controller";
import { SessionBridge } from "./session-bridge";
import { FakeNet, fullSettings, project, task } from "./test-helpers";
import { openWorkspace, type Workspace } from "./workspace";

type TestSetup = Awaited<ReturnType<typeof createTestRenderer>>;

const PTY_RPCS = new Set<string>([
    MSG.SESSION_SNAPSHOT,
    MSG.SESSION_HISTORY,
    MSG.TERMINAL_RESIZE,
    MSG.SESSION_INPUT,
]);

function sdkRef(id = "sdk-1", overrides: Partial<SessionRef> = {}): SessionRef {
    return {
        id,
        type: "claude",
        mode: "sdk",
        label: "Claude Mobile",
        createdAt: "2026-12-13T00:00:00.000Z",
        state: "live",
        ...overrides,
    };
}

function sdkWorkspaceNet(initialSdk: SessionRef): FakeNet {
    const net = new FakeNet();
    const taskRecord = { ...task("t1", "p1", "Task One"), sessions: [initialSdk] };
    net.responses.set(MSG.PROJECT_LIST, { projects: [project("p1", "Project One")] });
    net.responses.set(MSG.TASK_LIST, { tasks: [taskRecord] });
    net.responses.set(MSG.MASTER_SESSIONS_LIST, { sessions: [] });
    net.responses.set(MSG.SYSTEM_INFO, {
        editors: [],
        homedir: "/tmp",
        schedulerEnabled: true,
        hostname: "test",
    });
    net.responses.set(MSG.SETTINGS_GET, fullSettings());
    net.responses.set(MSG.FLOW_DEFINITIONS_LIST, { flows: [] });
    net.responses.set(MSG.FLOW_ACTIONS_LIST, { actions: [] });
    net.responses.set(MSG.FLOW_RUNS_LIST, { runs: [] });
    net.responses.set(MSG.SCHEDULE_LIST, { schedules: [] });
    net.responses.set(MSG.NOTIFICATION_LIST, { notifications: [] });
    net.responses.set(MSG.SESSION_CLOSE, { success: true });
    return net;
}

async function waitFor(condition: () => boolean): Promise<void> {
    for (let attempt = 0; attempt < 400; attempt++) {
        if (condition()) return;
        await Bun.sleep(5);
    }
    throw new Error("Timed out waiting for condition");
}

describe("TUI SDK non-PTY handling and launch modes", () => {
    const cleanups: Array<() => void> = [];

    afterEach(() => {
        for (const cleanup of cleanups.splice(0).reverse()) cleanup();
    });

    async function setupRenderer(): Promise<TestSetup> {
        const test = await createTestRenderer({ width: 100, height: 24, kittyKeyboard: true });
        cleanups.push(() => test.renderer.destroy());
        return test;
    }

    it("drives an SDK session through openWorkspace with zero SessionBridge constructions or PTY RPCs while close succeeds", async () => {
        let bridgeAttachCalls = 0;
        const originalAttach = SessionBridge.prototype.attach;
        SessionBridge.prototype.attach = function (this: SessionBridge): Promise<void> {
            bridgeAttachCalls++;
            return originalAttach.call(this);
        };
        cleanups.push(() => {
            SessionBridge.prototype.attach = originalAttach;
        });

        const test = await setupRenderer();
        const net = sdkWorkspaceNet(sdkRef("sdk-1"));
        const workspace: Workspace = await openWorkspace(net, {
            renderer: test.renderer,
            machineId: "local",
            machineLabel: "This machine",
            local: true,
            onQuit: () => undefined,
        });
        cleanups.push(() => workspace.dispose());

        // Move from Master -> Project One -> Task One (which owns the SDK session).
        test.mockInput.pressArrow("down");
        test.mockInput.pressArrow("down");
        await test.renderOnce();

        const frameWithSdk = test.captureCharFrame();
        expect(frameWithSdk).toContain("Claude Mobile [sdk]");
        expect(frameWithSdk).toContain("SDK session (Claude)");
        expect(frameWithSdk).toContain("managed from Mobile Companion");

        // Attempting to focus via Enter keeps UI focus (never enters PTY session focus).
        test.mockInput.pressEnter();
        await test.renderOnce();
        expect(workspace.app.focus).toBe("ui");

        // Resize event + explicit resetSessionResizes send zero PTY RPCs.
        test.renderer.emit(CliRenderEvents.RESIZE, 120, 30);
        workspace.resetSessionResizes();
        await test.renderOnce();

        // Owner switch away and back sends zero PTY RPCs.
        test.mockInput.pressArrow("up");
        await test.renderOnce();
        test.mockInput.pressArrow("down");
        await test.renderOnce();

        // Reconnect sends zero PTY RPCs.
        net.emitStatus(false);
        net.emitStatus(true);
        await Bun.sleep(20);

        expect(bridgeAttachCalls).toBe(0);
        expect(net.requests.filter((request) => PTY_RPCS.has(request.type))).toEqual([]);

        // Closing the SDK session with `q` + Enter sends MSG.SESSION_CLOSE.
        test.mockInput.pressKey("q");
        await test.renderOnce();
        test.mockInput.pressEnter();
        await waitFor(() =>
            net.requests.some(
                (request) =>
                    request.type === MSG.SESSION_CLOSE &&
                    (request.payload as { sessionId?: string }).sessionId === "sdk-1",
            ),
        );

        // Backend removes the session and notifies the store.
        net.emit(MSG.TASK_UPDATED, { ...task("t1", "p1", "Task One"), sessions: [] });
        await test.renderOnce();

        expect(bridgeAttachCalls).toBe(0);
        expect(net.requests.filter((request) => PTY_RPCS.has(request.type))).toEqual([]);
    });

    it("SessionController never invokes createBridge for SDK sessions and sends the mode it is given", async () => {
        const createdBridges: string[] = [];
        const requests: Array<{ type: string; payload: unknown }> = [];
        const controller = new SessionController({
            createBridge(session) {
                createdBridges.push(session.id);
                return {
                    renderable: { id: `r-${session.id}` },
                    attach: async () => undefined,
                    setActive: () => undefined,
                    focus: () => undefined,
                    blur: () => undefined,
                    setInputEnabled: () => undefined,
                    resetResize: () => undefined,
                    destroy: () => undefined,
                } as unknown as ControllerBridge;
            },
            async request<T>(type: string, payload?: unknown) {
                requests.push({ type, payload });
                return { sessionId: "cli-created", mode: "cli" } as T;
            },
            onChange() {},
        });

        const owner = { kind: "task" as const, taskId: "t1", projectId: "p1" };
        controller.reconcile(owner, [sdkRef("sdk-1")]);
        expect(createdBridges).toEqual([]);
        expect(controller.tabs).toHaveLength(1);
        expect(controller.tabs[0]?.mode).toBe("sdk");
        expect(controller.tabs[0]?.bridge).toBeNull();

        controller.reattach();
        controller.resetResizes();
        await controller.close("sdk-1");
        expect(requests).toEqual([{ type: MSG.SESSION_CLOSE, payload: { sessionId: "sdk-1" } }]);

        await controller.create(owner, { taskId: "t1", type: "claude" });
        await controller.create(owner, { taskId: "t1", type: "codex", mode: "sdk" });
        expect(
            requests.filter((req) => req.type === MSG.SESSION_CREATE).map((req) => req.payload),
        ).toEqual([
            { taskId: "t1", type: "claude" },
            { taskId: "t1", type: "codex", mode: "sdk" },
        ]);

        controller.destroy();
    });

    it("an SDK action started through the real controller becomes a tab without a terminal", async () => {
        const createdBridges: string[] = [];
        const requests: Array<{ type: string; payload: unknown }> = [];
        const request = async <T>(type: string, payload?: unknown) => {
            requests.push({ type, payload });
            return { sessionId: "sdk-new", mode: "sdk" } as T;
        };
        const controller = new SessionController({
            createBridge(session) {
                createdBridges.push(session.id);
                throw new Error("a chat has no terminal");
            },
            request,
            onChange() {},
        });
        const owner = { kind: "task" as const, taskId: "t1", projectId: "p1" };
        const action: ActionDefinition = {
            id: "a1",
            name: "Review",
            prompt: "Review diff",
            sessionType: "claude",
            sessionMode: "sdk",
            standalone: true,
            createdAt: "now",
            updatedAt: "now",
        };
        await new ActionRunner(new FakeNet(), controller).run(owner, action);
        expect(requests).toMatchObject([
            { type: MSG.SESSION_CREATE, payload: { mode: "sdk", cliFallback: true } },
        ]);
        controller.reconcile(owner, [sdkRef("sdk-new")]);
        expect(controller.tabs).toMatchObject([{ id: "sdk-new", mode: "sdk", bridge: null }]);
        expect(createdBridges).toEqual([]);
        controller.destroy();
    });

    it("ActionRunner.run sends explicit mode=cli for agent actions without a mode and for shells", async () => {
        const net = new FakeNet();
        net.responses.set(MSG.SHELLS_LIST, {
            shells: [{ name: "zsh", path: "/bin/zsh" }],
            systemShellPath: "/bin/zsh",
        });
        net.responses.set(MSG.SETTINGS_GET, fullSettings());
        net.responses.set(MSG.SESSION_INPUT, { success: true });

        const payloads: unknown[] = [];
        const runner = new ActionRunner(net, {
            create: async (_owner, payload) => {
                payloads.push(payload);
                return "action-session";
            },
        });

        const agentAction: ActionDefinition = {
            id: "a1",
            name: "Review",
            prompt: "Review diff",
            sessionType: "claude",
            standalone: true,
            createdAt: "now",
            updatedAt: "now",
        };
        const shellAction: ActionDefinition = {
            ...agentAction,
            id: "a2",
            name: "Build",
            prompt: "bun run build",
            sessionType: "shell",
        };

        await runner.run({ kind: "project", projectId: "p1" }, agentAction);
        await runner.run({ kind: "master" }, shellAction);

        expect(payloads).toEqual([
            {
                projectId: "p1",
                type: "claude",
                mode: "cli",
                label: "Review",
                prompt: "Review diff",
                agentOptions: undefined,
            },
            {
                master: true,
                type: "shell",
                mode: "cli",
                label: "Build",
                shell: "/bin/zsh",
            },
        ]);
    });
});
