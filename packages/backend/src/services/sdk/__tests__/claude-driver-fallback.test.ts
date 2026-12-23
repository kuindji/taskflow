import { describe, expect, test } from "bun:test";
import type { ChildProcess, spawn } from "child_process";
import { rm } from "fs/promises";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { MSG, type SessionCreateResponse } from "@taskflow/shared";
import { expectRejects } from "../../../../tests/expect-rejects";
import {
    createEventCollector,
    createFakeChild,
    createFakeQueryFn,
    flushMicrotasks,
    makeStartCtx,
    type FakeQueryController,
} from "../../../../tests/fake-claude-query";
import { createSdkSessionHarness } from "../../../../tests/fake-sdk";
import { ClaudeSdkDriver, type ClaudeQueryFn, type ClaudeSdkDriverDeps } from "../claude-driver";

const DOWNLOADED = "0.3.360";

/** An SDK that spawns Claude the way the real one does. */
function spawnClaude(ctrl: FakeQueryController): void {
    ctrl.options?.spawnClaudeCodeProcess?.({
        command: "/usr/local/bin/claude",
        args: [],
        cwd: "/tmp/project",
        env: {},
        signal: new AbortController().signal,
    });
}

/** Starts, then fails before Claude is initialized. */
function failingSdk(message: string) {
    return createFakeQueryFn((ctrl) => {
        spawnClaude(ctrl);
        ctrl.pushMessage({
            type: "system",
            subtype: "init",
            session_id: "leaked-native-id",
            claude_code_version: "2.1.1",
        } as unknown as SDKMessage);
        ctrl.initPromise = Bun.sleep(2).then(() => Promise.reject(new Error(message)));
    });
}

const workingSdk = () => createFakeQueryFn(spawnClaude);

function init(version: string): SDKMessage {
    return {
        type: "system",
        subtype: "init",
        session_id: "00000000-0000-4000-8000-000000000001",
        claude_code_version: version,
    } as unknown as SDKMessage;
}

interface Setup {
    downloaded: ClaudeQueryFn;
    builtIn: ClaudeQueryFn;
    deps?: Partial<ClaudeSdkDriverDeps>;
}

function setUp({ downloaded, builtIn, deps }: Setup) {
    const marked: string[] = [];
    const stopped: number[] = [];
    const cliVersions: string[] = [];
    const children: ChildProcess[] = [];
    const sdks = {
        builtIn: { version: "0.3.355", builtIn: true, query: builtIn },
        active: { version: DOWNLOADED, builtIn: false, query: downloaded },
    };
    const driver = new ClaudeSdkDriver({
        sdkStore: {
            active: () => sdks.active,
            builtIn: () => sdks.builtIn,
            markBad: (version) => {
                marked.push(version);
                return Promise.resolve();
            },
        },
        onCliVersion: (version) => cliVersions.push(version),
        resolveExecutable: () => ({ kind: "native", executablePath: "/usr/local/bin/claude" }),
        spawnProcess: (() => {
            const child = createFakeChild(1001 + children.length);
            children.push(child);
            return child;
        }) as unknown as typeof spawn,
        stopProcessTree: (pid) => {
            stopped.push(pid);
            children[pid - 1001].emit("exit", 1, null);
            return Promise.resolve({ status: "stopped" });
        },
        buildPath: () => "/usr/bin",
        baseEnv: () => ({}),
        ...deps,
    });
    return { driver, sdks, marked, stopped, cliVersions, children };
}

describe("ClaudeSdkDriver with a downloaded SDK", () => {
    test("runs the session on it", async () => {
        const downloaded = workingSdk();
        const { driver, marked } = setUp({
            downloaded: downloaded.queryFn,
            builtIn: () => {
                throw new Error("not this one");
            },
        });
        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);
        expect(collector.pids.map(({ pid }) => pid)).toEqual([1001]);
        downloaded.getLast().pushMessage({
            ...init("2.1.360"),
            session_id: "native-2",
        });
        await flushMicrotasks();
        expect(collector.nativeIds).toEqual(["native-2"]);
        downloaded.getLast().end();
        await flushMicrotasks();
        expect(collector.processExits).toHaveLength(1);
        expect(collector.exits).toHaveLength(1);
        expect(marked).toEqual([]);
        await handle.close();
    });

    test("starts once more on the built-in one, with no trace of the first attempt", async () => {
        const downloaded = failingSdk("protocol mismatch");
        const builtIn = workingSdk();
        const { driver, marked, stopped, cliVersions } = setUp({
            downloaded: downloaded.queryFn,
            builtIn: builtIn.queryFn,
        });
        const collector = createEventCollector();
        const ctx = makeStartCtx();
        const handle = await driver.start(ctx, collector.callbacks);

        expect(marked).toEqual([DOWNLOADED]);
        expect(stopped).toEqual([1001]);
        expect(collector.pids.map(({ pid }) => pid)).toEqual([1002]);
        expect(collector.processExits).toEqual([]);
        expect(collector.exits).toEqual([]);
        expect(collector.nativeIds).toEqual([]);
        expect(cliVersions).toEqual([]);
        expect(downloaded.getLast().closed).toBe(true);
        expect(builtIn.getLast().options?.sessionId).toBe(ctx.initialNativeSessionId);

        await handle.sendPrompt("hello");
        await flushMicrotasks();
        expect(builtIn.getLast().prompts).toHaveLength(1);
        expect(downloaded.getLast().prompts).toHaveLength(0);
        await handle.close();
    });

    test("resumes the same conversation on the second attempt", async () => {
        const builtIn = workingSdk();
        const { driver, marked } = setUp({
            downloaded: failingSdk("x").queryFn,
            builtIn: builtIn.queryFn,
        });
        const handle = await driver.start(
            makeStartCtx({ initialNativeSessionId: undefined, resumeNativeSessionId: "native-9" }),
            createEventCollector().callbacks,
        );
        expect(builtIn.getLast().options?.resume).toBe("native-9");
        expect(marked).toEqual([DOWNLOADED]);
        await handle.close();
    });

    test("marks nothing when both fail, and shows the second error", async () => {
        const { driver, marked, stopped } = setUp({
            downloaded: failingSdk("first").queryFn,
            builtIn: failingSdk("Please sign in").queryFn,
        });
        const collector = createEventCollector();
        await expectRejects(driver.start(makeStartCtx(), collector.callbacks), "Please sign in");
        expect(marked).toEqual([]);
        expect(stopped).toEqual([1001, 1002]);
        expect(collector.pids.map(({ pid }) => pid)).toEqual([1002]);
        expect(collector.processExits).toHaveLength(1);
    });

    test("an abort is never tried again", async () => {
        const abort = new AbortController();
        const downloaded = createFakeQueryFn(spawnClaude, { initPromise: new Promise(() => {}) });
        const builtIn = workingSdk();
        const { driver, marked, stopped } = setUp({
            downloaded: downloaded.queryFn,
            builtIn: builtIn.queryFn,
        });
        const collector = createEventCollector();
        const starting = driver.start(makeStartCtx({ signal: abort.signal }), collector.callbacks);
        await flushMicrotasks();
        abort.abort();
        await expectRejects(starting, "aborted");
        expect(() => builtIn.getLast()).toThrow();
        expect(marked).toEqual([]);
        expect(stopped).toEqual([1001]);
        // The error is the first attempt's, so what it reported counts.
        expect(collector.pids.map(({ pid }) => pid)).toEqual([1001]);
        expect(collector.processExits).toHaveLength(1);
    });

    test("an abort while the failed attempt is torn down is never tried again", async () => {
        const abort = new AbortController();
        const builtIn = workingSdk();
        const { driver, marked } = setUp({
            downloaded: failingSdk("first").queryFn,
            builtIn: builtIn.queryFn,
            deps: {
                stopProcessTree: () => {
                    abort.abort();
                    return Promise.resolve({ status: "stopped" });
                },
            },
        });
        await expectRejects(
            driver.start(makeStartCtx({ signal: abort.signal }), createEventCollector().callbacks),
            "first",
        );
        expect(() => builtIn.getLast()).toThrow();
        expect(marked).toEqual([]);
    });

    test("a process that could not be stopped is never doubled", async () => {
        const builtIn = workingSdk();
        const { driver, marked, children } = setUp({
            downloaded: failingSdk("first").queryFn,
            builtIn: builtIn.queryFn,
            deps: {
                stopProcessTree: () =>
                    Promise.resolve({ status: "failed", error: "still running" }),
            },
        });
        const collector = createEventCollector();
        const error = await driver.start(makeStartCtx(), collector.callbacks).then(
            () => null,
            (reason: unknown) => reason,
        );
        expect(error).toMatchObject({ name: "SdkStartupTeardownError", message: "still running" });
        expect(error).toHaveProperty("retryTeardown");
        expect(() => builtIn.getLast()).toThrow();
        expect(marked).toEqual([]);
        expect(collector.pids.map(({ pid }) => pid)).toEqual([1001]);
        // It ends later, and its token must go then.
        expect(collector.processExits).toEqual([]);
        children[0].emit("exit", 1, null);
        expect(collector.processExits).toHaveLength(1);
    });

    test.each([
        ["throws", false],
        ["spawns Claude and then throws", true],
    ])("a query that %s leaves no process and is tried again", async (_name, spawns) => {
        const fake = createFakeQueryFn((ctrl) => {
            if (spawns) spawnClaude(ctrl);
            throw new Error("no such option");
        });
        const builtIn = workingSdk();
        const { driver, marked, stopped } = setUp({
            downloaded: fake.queryFn,
            builtIn: builtIn.queryFn,
        });
        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);
        expect(marked).toEqual([DOWNLOADED]);
        expect(stopped).toEqual(spawns ? [1001] : []);
        expect(collector.pids.map(({ pid }) => pid)).toEqual([spawns ? 1002 : 1001]);
        expect(collector.processExits).toEqual([]);
        await handle.close();
    });

    test("a query that spawns, throws and can't be stopped can be stopped later", async () => {
        const fake = createFakeQueryFn((ctrl) => {
            spawnClaude(ctrl);
            throw new Error("no such option");
        });
        let stops = 0;
        const { driver } = setUp({
            downloaded: fake.queryFn,
            builtIn: workingSdk().queryFn,
            deps: {
                stopProcessTree: () =>
                    Promise.resolve(
                        ++stops === 1
                            ? { status: "failed", error: "still running" }
                            : { status: "stopped" },
                    ),
            },
        });
        const error = await driver.start(makeStartCtx(), createEventCollector().callbacks).then(
            () => null,
            (reason: unknown) => reason,
        );
        expect(error).toMatchObject({ name: "SdkStartupTeardownError" });
        await (error as { retryTeardown: () => Promise<void> }).retryTeardown();
        expect(stops).toBe(2);
    });

    test("an SDK that never ends its messages does not hold up the second attempt", async () => {
        const hanging = failingSdk("protocol mismatch");
        const builtIn = workingSdk();
        const { driver, marked } = setUp({
            downloaded: (params) => {
                const started = hanging.queryFn(params);
                hanging.getLast().onClose = () => {
                    throw new Error("close failed too");
                };
                return started;
            },
            builtIn: builtIn.queryFn,
            deps: { stopTimeoutMs: 20 },
        });
        const handle = await driver.start(makeStartCtx(), createEventCollector().callbacks);
        expect(marked).toEqual([DOWNLOADED]);
        await handle.close();
    });

    test("a running session keeps its SDK when another becomes active", async () => {
        const first = workingSdk();
        const second = workingSdk();
        const { driver, sdks } = setUp({
            downloaded: first.queryFn,
            builtIn: workingSdk().queryFn,
        });
        const one = await driver.start(makeStartCtx(), createEventCollector().callbacks);
        sdks.active = { version: "0.3.361", builtIn: false, query: second.queryFn };
        const two = await driver.start(makeStartCtx(), createEventCollector().callbacks);
        await one.sendPrompt("one");
        await two.sendPrompt("two");
        await flushMicrotasks();
        expect(first.getLast().prompts).toHaveLength(1);
        expect(second.getLast().prompts).toHaveLength(1);
        await Promise.all([one.close(), two.close()]);
    });

    test("the setting is read for every session", async () => {
        const downloaded = workingSdk();
        const builtIn = workingSdk();
        let useBuiltIn = true;
        const { driver } = setUp({
            downloaded: downloaded.queryFn,
            builtIn: builtIn.queryFn,
            deps: { useBuiltInSdk: () => Promise.resolve(useBuiltIn) },
        });
        const one = await driver.start(makeStartCtx(), createEventCollector().callbacks);
        expect(() => downloaded.getLast()).toThrow();
        expect(builtIn.getLast().options).toBeDefined();
        useBuiltIn = false;
        const two = await driver.start(makeStartCtx(), createEventCollector().callbacks);
        expect(downloaded.getLast().options).toBeDefined();
        await Promise.all([one.close(), two.close()]);
    });

    test("a failing built-in SDK is not tried twice", async () => {
        let starts = 0;
        const failing = createFakeQueryFn((ctrl) => {
            starts++;
            ctrl.initPromise = Promise.reject(new Error("Please sign in"));
        });
        const { driver, marked } = setUp({
            downloaded: workingSdk().queryFn,
            builtIn: failing.queryFn,
            deps: { useBuiltInSdk: () => Promise.resolve(true) },
        });
        await expectRejects(
            driver.start(makeStartCtx(), createEventCollector().callbacks),
            "Please sign in",
        );
        expect(starts).toBe(1);
        expect(marked).toEqual([]);
    });

    test("tells the CLI's version once in a session of two turns", async () => {
        const downloaded = workingSdk();
        const { driver, cliVersions } = setUp({
            downloaded: downloaded.queryFn,
            builtIn: workingSdk().queryFn,
        });
        const handle = await driver.start(makeStartCtx(), createEventCollector().callbacks);
        downloaded.getLast().pushMessage(init("2.1.360"));
        await flushMicrotasks();
        downloaded.getLast().pushMessage(init("2.1.360"));
        await flushMicrotasks();
        expect(cliVersions).toEqual(["2.1.360"]);
        await handle.close();
    });
});

describe("a session that started on the second attempt", () => {
    test("is published once, with its token, its process and one first prompt", async () => {
        const builtIn = workingSdk();
        const downloaded = failingSdk("protocol mismatch");
        const { driver, marked, stopped } = setUp({
            downloaded: downloaded.queryFn,
            builtIn: builtIn.queryFn,
        });
        const harness = await createSdkSessionHarness("taskflow-sdk-fallback-", {
            sdkDriver: driver,
        });
        const { router, store, sdkManager, broadcasts, projectPath } = harness;
        try {
            const project = await store.addProject({ name: "proj", path: projectPath });
            const task = await store.createTask({
                projectId: project.id,
                title: "Task",
                description: "",
                worktree: { enabled: false, path: null, branch: null, pr: null },
            });
            const { sessionId } = (await router.handle(MSG.SESSION_CREATE, {
                taskId: task.id,
                type: "claude",
                mode: "sdk",
                prompt: "First prompt",
            })) as SessionCreateResponse;
            await flushMicrotasks();

            expect(marked).toEqual([DOWNLOADED]);
            expect(broadcasts.some(({ type }) => type === MSG.SESSION_EXITED)).toBe(false);
            const token = builtIn.getLast().options?.env?.TASKFLOW_API_TOKEN ?? "";
            expect(sdkManager.verifyAgentToken(token)).toMatchObject({ sessionId });
            expect(builtIn.getLast().prompts).toHaveLength(1);
            expect(downloaded.getLast().prompts).toHaveLength(0);
            expect((await store.getTask(task.id))?.sessions).toHaveLength(1);
            await sdkManager.stopAllSessions();
            expect(stopped).toEqual([1001, 1002]);
        } finally {
            await sdkManager.stopAllSessions();
            await rm(harness.tempDir, { recursive: true, force: true });
        }
    });
});
