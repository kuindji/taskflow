import { afterAll, beforeAll, expect, test } from "bun:test";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MSG, type ActionDefinition, type ShellListResponse } from "@taskflow/shared";
import { closeConnection, openConnection, setPrimary } from "@/lib/connection-registry";
import { startTestServer, type TestServer } from "@/lib/test-ws-server";
import { resetBackend } from "@/stores/store-reset";
import { useTaskStore } from "@/stores/task-store";
import { useUIStore } from "@/stores/ui-store";
import { useRunMenu } from "./useRunMenu";

// @ts-expect-error react act env flag, no upstream type for this global
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const shells: ShellListResponse = {
    shells: [{ name: "zsh", path: "/bin/zsh" }],
    systemShellPath: "/bin/zsh",
};

let holdScripts: Promise<void> | null = null;
let scriptsPayload: Record<string, string> = { dev: "b dev" };

/** A machine holding project `p` at `/repos/p`, as both would for one checkout. */
function startMachine(label: string): TestServer {
    return startTestServer(label, (type) => {
        if (type === MSG.SCRIPTS_LIST) {
            const payload =
                label === "b" ? { scripts: scriptsPayload } : { scripts: { dev: `${label} dev` } };
            return holdScripts ? holdScripts.then(() => payload) : payload;
        }
        if (type === MSG.AGENT_COMMANDS_LIST) return { commands: [] };
        if (type === MSG.SHELLS_LIST) return shells;
        if (type === MSG.SESSION_CREATE) return { sessionId: `session-${label}` };
        if (type === MSG.PROJECT_LIST) return { projects: [] };
        if (type === MSG.TASK_LIST) return { tasks: [] };
        if (type === MSG.FLOW_DEFINITIONS_LIST) return { flows: [] };
        if (type === MSG.FLOW_ACTIONS_LIST) return { actions: [] };
        if (type === MSG.AGENTS_LIST) return { agents: [] };
        return {};
    });
}

async function until(predicate: () => boolean | Promise<boolean>): Promise<void> {
    const deadline = Date.now() + 2000;
    while (!(await predicate())) {
        if (Date.now() > deadline) throw new Error("timed out waiting for the request");
        await Bun.sleep(10);
    }
}

let a: TestServer;
let b: TestServer;
let root: Root;
let menu: ReturnType<typeof useRunMenu> | null = null;

function Probe() {
    const result = useRunMenu({
        backendId: "b",
        projectId: "p",
        projectPath: "/repos/p",
        enabled: true,
    });
    useEffect(() => {
        menu = result;
    }, [result]);
    return null;
}

beforeAll(async () => {
    a = startMachine("a");
    b = startMachine("b");
    await openConnection("a", a.origin);
    await openConnection("b", b.origin);
    setPrimary("a");
    root = createRoot(document.createElement("div"));
});

afterAll(async () => {
    await act(async () => root.unmount());
    for (const id of ["a", "b"]) {
        closeConnection(id, "detach");
        resetBackend(id);
    }
    a.stop();
    b.stop();
});

const typesAt = (server: TestServer) => server.received.map((r) => r.type);

test("a run menu for another machine's project asks that machine, and only it", async () => {
    await act(async () => root.render(<Probe />));
    await act(() =>
        until(
            () =>
                typesAt(b).includes(MSG.SCRIPTS_LIST) &&
                typesAt(b).includes(MSG.AGENT_COMMANDS_LIST),
        ),
    );
    await act(() => until(() => menu?.data.scripts.dev === "b dev"));

    expect(typesAt(a)).toEqual([]);
    expect(menu?.data.backendId).toBe("b");
    expect(menu?.data.projectId).toBe("p");
});

test("a script run from that menu starts its shell on the project's machine", async () => {
    await act(async () => menu?.callbacks.onRunScript("dev"));
    await act(() => until(() => typesAt(b).includes(MSG.SESSION_INPUT)));

    expect(typesAt(b)).toContain(MSG.SHELLS_LIST);
    expect(typesAt(b)).toContain(MSG.SESSION_CREATE);
    expect(typesAt(a)).toEqual([]);
});

test("a run from a project's menu shows that project, not the task left open", async () => {
    const before = b.received.filter((m) => m.type === MSG.SESSION_CREATE).length;
    useTaskStore.getState().setActiveTask("t1");
    useUIStore.getState().setActiveProject("other");

    await act(async () => menu?.callbacks.onRunScript("dev"));
    await act(() =>
        until(() => b.received.filter((m) => m.type === MSG.SESSION_CREATE).length > before),
    );

    expect(useTaskStore.getState().activeTaskId).toBeNull();
    expect(useUIStore.getState().activeProjectId).toBe("p");
});

test("onRunAction forwards overridden agentType and resets incompatible saved options", async () => {
    const beforeCount = b.received.filter((m) => m.type === MSG.SESSION_CREATE).length;
    const action: ActionDefinition = {
        id: "act-1",
        name: "Code Review",
        prompt: "Review diff",
        sessionType: "claude",
        agentOptions: { type: "claude", model: "opus" },
        standalone: true,
        createdAt: "",
        updatedAt: "",
    };

    await act(async () => {
        menu?.callbacks.onRunAction(action, { agentType: "codex" });
    });
    await act(() =>
        until(() => b.received.filter((m) => m.type === MSG.SESSION_CREATE).length > beforeCount),
    );

    const created = b.received.filter((m) => m.type === MSG.SESSION_CREATE).at(-1);
    const payload = created?.payload as {
        type?: string;
        agentOptions?: unknown;
        prompt?: string;
    };
    expect(payload.type).toBe("codex");
    expect(payload.prompt).toBe("Review diff");
    expect(payload.agentOptions).toBeUndefined();
});

test("lazy first open and reopen gate stale scripts synchronously while fetching", async () => {
    let releaseFirst = () => {};
    holdScripts = new Promise<void>((resolve) => {
        releaseFirst = resolve;
    });
    scriptsPayload = { dev: "first" };

    const latest: { current: ReturnType<typeof useRunMenu> | null } = { current: null };
    function LazyProbe({ enabled, openEpoch }: { enabled: boolean; openEpoch: number }) {
        const result = useRunMenu({
            backendId: "b",
            projectId: "p",
            projectPath: "/repos/p",
            enabled,
            openEpoch,
        });
        useEffect(() => {
            latest.current = result;
        }, [result]);
        return null;
    }

    const lazyRoot = createRoot(document.createElement("div"));
    await act(async () => lazyRoot.render(<LazyProbe enabled={false} openEpoch={0} />));
    expect(latest.current?.data.loading).toBe(false);
    expect(latest.current?.data.scripts).toEqual({});

    // First opening: loading is synchronously true before the delayed reply lands.
    await act(async () => lazyRoot.render(<LazyProbe enabled={true} openEpoch={1} />));
    expect(latest.current?.data.loading).toBe(true);
    expect(latest.current?.data.scripts).toEqual({});

    releaseFirst();
    await until(async () => {
        await act(async () => {
            await Bun.sleep(10);
        });
        return latest.current?.data.loading === false;
    });
    expect(latest.current?.data.scripts).toEqual({ dev: "first" });

    // Reopen with a new openEpoch: stale scripts are hidden immediately until refresh completes.
    let releaseSecond = () => {};
    holdScripts = new Promise<void>((resolve) => {
        releaseSecond = resolve;
    });
    scriptsPayload = { test: "second" };

    await act(async () => lazyRoot.render(<LazyProbe enabled={false} openEpoch={1} />));
    await act(async () => lazyRoot.render(<LazyProbe enabled={true} openEpoch={2} />));
    expect(latest.current?.data.loading).toBe(true);
    expect(latest.current?.data.scripts).toEqual({});

    releaseSecond();
    await until(async () => {
        await act(async () => {
            await Bun.sleep(10);
        });
        return latest.current?.data.loading === false;
    });
    expect(latest.current?.data.scripts).toEqual({ test: "second" });

    holdScripts = null;
    scriptsPayload = { dev: "b dev" };
    await act(async () => lazyRoot.unmount());
});

test("a saved action launches in its own mode, an agent command as CLI", async () => {
    const sessionCreates = () =>
        b.received.filter((r) => r.type === MSG.SESSION_CREATE).map((r) => r.payload);
    const before = sessionCreates().length;
    const review: ActionDefinition = {
        id: "act-1",
        name: "Review",
        prompt: "/review",
        sessionType: "opencode",
        createdAt: "2026-12-16T00:00:00.000Z",
        updatedAt: "2026-12-16T00:00:00.000Z",
    };
    for (const sessionMode of [undefined, "sdk", "default"] as const) {
        await act(async () => menu?.callbacks.onRunAction({ ...review, sessionMode }));
    }
    await act(async () => menu?.callbacks.onRunAgentCommand({ name: "deploy", source: "project" }));
    await act(() => until(() => sessionCreates().length >= before + 4));

    const launched = sessionCreates().slice(before) as {
        prompt: string;
        mode?: string;
        cliFallback?: boolean;
    }[];
    expect(launched.map(({ prompt, mode, cliFallback }) => [prompt, mode, cliFallback])).toEqual([
        ["/review", "cli", undefined],
        ["/review", "sdk", true],
        ["/review", undefined, undefined],
        ["/deploy", "cli", undefined],
    ]);
});
