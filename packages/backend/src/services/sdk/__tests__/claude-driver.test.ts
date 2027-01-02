import { inlinePreviewFixture } from "./inline-preview-fixture";
import { renderCases, checkRenderUpserts } from "./html-render-cases";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, writeFileSync } from "fs";
import { readdir, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import type {
    Options,
    PermissionUpdate,
    Query,
    SDKMessage,
    SDKPermissionRuleEntry,
    SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk";
import type {
    ClaudePermissionMode,
    SdkCommand,
    SdkStreamEvent,
    SdkTurnItem,
} from "@taskflow/shared";
import { expectRejects } from "../../../../tests/expect-rejects";
import {
    createEventCollector,
    createFakeChild,
    createFakeQueryFn,
    flushMicrotasks,
    makeStartCtx,
    type FakeQueryController,
} from "../../../../tests/fake-claude-query";
import { ClaudeSdkDriver } from "../claude-driver";
import type { SdkDriverStartContext, SdkPromptImage } from "../types";
import { createMediaStore, type MediaStore } from "../../media/media-store";
import { createToolImageSink, toolOutputImageLookup } from "../../media/tool-images";

describe("ClaudeSdkDriver", () => {
    test("streams multi-turn text, adaptive thinking, tool calls, tool results, and usage without duplicating reconciled text", async () => {
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({ kind: "native", executablePath: "/usr/local/bin/claude" }),
            baseEnv: () => ({ HOME: "/Users/test" }),
        });
        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);
        const ctrl = getLast();

        // System init sets native session id and config
        ctrl.pushMessage({
            type: "system",
            subtype: "init",
            session_id: "claude-native-1",
            model: "claude-sonnet-5",
            permissionMode: "default",
        } as unknown as SDKMessage);

        // Turn 1
        await handle.sendPrompt("Run tests and explain");
        await flushMicrotasks();
        expect(ctrl.prompts).toHaveLength(1);
        const firstPromptMessage = ctrl.prompts[0].message as { content?: unknown };
        expect(firstPromptMessage.content).toEqual([
            { type: "text", text: "Run tests and explain" },
        ]);

        // Stream message_start + thinking + text + Bash tool_use
        ctrl.pushMessage({
            type: "stream_event",
            session_id: "claude-native-1",
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000101",
            event: {
                type: "message_start",
                message: {
                    id: "msg_1",
                    usage: { input_tokens: 100, output_tokens: 0 },
                },
            },
        } as unknown as SDKMessage);

        ctrl.pushMessage({
            type: "stream_event",
            session_id: "claude-native-1",
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000102",
            event: {
                type: "content_block_start",
                index: 0,
                content_block: { type: "thinking", thinking: "" },
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "stream_event",
            session_id: "claude-native-1",
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000103",
            event: {
                type: "content_block_delta",
                index: 0,
                delta: { type: "thinking_delta", thinking: "Let me run bun test." },
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "stream_event",
            session_id: "claude-native-1",
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000104",
            event: { type: "content_block_stop", index: 0 },
        } as unknown as SDKMessage);

        ctrl.pushMessage({
            type: "stream_event",
            session_id: "claude-native-1",
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000105",
            event: {
                type: "content_block_start",
                index: 1,
                content_block: { type: "text", text: "" },
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "stream_event",
            session_id: "claude-native-1",
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000106",
            event: {
                type: "content_block_delta",
                index: 1,
                delta: { type: "text_delta", text: "Running " },
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "stream_event",
            session_id: "claude-native-1",
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000107",
            event: {
                type: "content_block_delta",
                index: 1,
                delta: { type: "text_delta", text: "tests now." },
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "stream_event",
            session_id: "claude-native-1",
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000108",
            event: { type: "content_block_stop", index: 1 },
        } as unknown as SDKMessage);

        // Complete assistant message reconciles streamed thinking/text and adds tool calls
        ctrl.pushMessage({
            type: "assistant",
            session_id: "claude-native-1",
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000109",
            message: {
                id: "msg_1",
                content: [
                    { type: "thinking", thinking: "Let me run bun test." },
                    { type: "text", text: "Running tests now." },
                    {
                        type: "tool_use",
                        id: "tool_bash_1",
                        name: "Bash",
                        input: { command: "bun test" },
                    },
                    {
                        type: "tool_use",
                        id: "tool_edit_1",
                        name: "Edit",
                        input: {
                            file_path: "/tmp/project/a.ts",
                            old_string: "const x = 1;",
                            new_string: "const x = 2;",
                        },
                    },
                    {
                        type: "tool_use",
                        id: "tool_read_1",
                        name: "Read",
                        input: { file_path: "/tmp/project/a.ts", offset: 1, limit: 10 },
                    },
                    {
                        type: "tool_use",
                        id: "tool_grep_1",
                        name: "Grep",
                        input: { pattern: "TODO" },
                    },
                    {
                        type: "tool_use",
                        id: "tool_todo_1",
                        name: "TodoWrite",
                        input: {
                            todos: [
                                { id: "1", content: "Run tests", status: "completed" },
                                { id: "2", content: "Report results", status: "in_progress" },
                            ],
                        },
                    },
                    {
                        type: "tool_use",
                        id: "tool_custom_1",
                        name: "WebFetch",
                        input: { url: "https://example.com" },
                    },
                ],
            },
        } as unknown as SDKMessage);

        // Tool results
        ctrl.pushMessage({
            type: "user",
            session_id: "claude-native-1",
            parent_tool_use_id: null,
            tool_use_result: { stdout: "4 pass", stderr: "", exitCode: 0 },
            message: {
                role: "user",
                content: [
                    { type: "tool_result", tool_use_id: "tool_bash_1", content: "4 pass" },
                    { type: "tool_result", tool_use_id: "tool_edit_1", content: "Edited" },
                    { type: "tool_result", tool_use_id: "tool_read_1", content: "const x = 2;" },
                    {
                        type: "tool_result",
                        tool_use_id: "tool_grep_1",
                        content: "src/a.ts:12:// TODO: fix",
                    },
                    {
                        type: "tool_result",
                        tool_use_id: "tool_custom_1",
                        content: "<html>ok</html>",
                    },
                ],
            },
        } as unknown as SDKMessage);

        // Result settles Turn 1
        ctrl.pushMessage({
            type: "result",
            subtype: "success",
            is_error: false,
            session_id: "claude-native-1",
            total_cost_usd: 0.042,
            usage: { input_tokens: 150, output_tokens: 80 },
            modelUsage: {
                "claude-sonnet-5": {
                    inputTokens: 200,
                    outputTokens: 90,
                    cacheReadInputTokens: 50,
                    cacheCreationInputTokens: 10,
                },
            },
            result: "Done",
        } as unknown as SDKMessage);

        // Turn 2
        await handle.sendPrompt("Follow up");
        ctrl.pushMessage({
            type: "assistant",
            session_id: "claude-native-1",
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000201",
            message: {
                id: "msg_2",
                content: [{ type: "text", text: "Second answer." }],
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "result",
            subtype: "success",
            is_error: false,
            session_id: "claude-native-1",
            total_cost_usd: 0.06,
            usage: { input_tokens: 50, output_tokens: 20 },
            modelUsage: {},
            result: "Second answer.",
        } as unknown as SDKMessage);

        await flushMicrotasks();

        expect(collector.nativeIds).toEqual(["claude-native-1"]);

        // Collect latest state of each item by ID
        const itemsById = new Map<string, SdkTurnItem>();
        for (const ev of collector.events) {
            if (ev.type === "item.upsert") {
                itemsById.set(ev.item.id, ev.item);
            }
        }
        const items = [...itemsById.values()];

        // No duplicate text/reasoning items for Turn 1
        const assistantMessages = items.filter((i) => i.kind === "assistant_message");
        expect(assistantMessages).toHaveLength(2);
        expect(assistantMessages[0].text).toBe("Running tests now.");
        expect(assistantMessages[0].streaming).toBe(false);
        expect(assistantMessages[1].text).toBe("Second answer.");

        const reasonings = items.filter((i) => i.kind === "reasoning");
        expect(reasonings).toHaveLength(1);
        expect(reasonings[0].text).toBe("Let me run bun test.");
        expect(reasonings[0].streaming).toBe(false);

        // Verify deltas were emitted during streaming
        const deltas = collector.events.filter((e) => e.type === "item.delta");
        expect(deltas.map((d) => d.delta)).toEqual([
            "Let me run bun test.",
            "Running ",
            "tests now.",
        ]);

        // Tool items settled correctly
        const bashItem = itemsById.get("tool_bash_1");
        expect(bashItem?.kind).toBe("command_execution");
        if (bashItem?.kind === "command_execution") {
            expect(bashItem.command).toBe("bun test");
            expect(bashItem.status).toBe("completed");
            expect(bashItem.output).toBe("4 pass");
            expect(bashItem.exitCode).toBe(0);
        }

        const editItem = itemsById.get("tool_edit_1");
        expect(editItem?.kind).toBe("file_change");
        if (editItem?.kind === "file_change") {
            expect(editItem.path).toBe("/tmp/project/a.ts");
            expect(editItem.operation).toBe("edit");
            expect(editItem.additions).toBe(1);
            expect(editItem.deletions).toBe(1);
            expect(editItem.status).toBe("completed");
        }

        const readItem = itemsById.get("tool_read_1");
        expect(readItem?.kind).toBe("file_read");
        if (readItem?.kind === "file_read") {
            expect(readItem.startLine).toBe(1);
            expect(readItem.endLine).toBe(10);
            expect(readItem.content).toBe("const x = 2;");
        }

        const grepItem = itemsById.get("tool_grep_1");
        expect(grepItem?.kind).toBe("file_search");
        if (grepItem?.kind === "file_search") {
            expect(grepItem.matches).toEqual([
                { path: "src/a.ts", line: 12, preview: "// TODO: fix" },
            ]);
            expect(grepItem.totalMatches).toBe(1);
        }

        const todoItem = itemsById.get("tool_todo_1");
        expect(todoItem?.kind).toBe("todo_list");
        if (todoItem?.kind === "todo_list") {
            expect(todoItem.items).toHaveLength(2);
        }

        const customItem = itemsById.get("tool_custom_1");
        expect(customItem?.kind).toBe("tool_call");
        if (customItem?.kind === "tool_call") {
            expect(customItem.toolName).toBe("WebFetch");
            expect(customItem.output).toBe("<html>ok</html>");
        }

        // Turn completions carry per-turn usage; session.usage carries cumulative totals
        const turnCompletions = collector.events.filter((e) => e.type === "turn.completed");
        expect(turnCompletions).toHaveLength(2);
        expect(turnCompletions[0].status).toBe("completed");
        expect(turnCompletions[0].usage).toEqual({
            inputTokens: 150,
            outputTokens: 80,
            totalCostUsd: 0.042,
        });
        expect(turnCompletions[1].status).toBe("completed");
        expect(turnCompletions[1].usage).toEqual({
            inputTokens: 50,
            outputTokens: 20,
            totalCostUsd: 0.018,
        });

        const sessionUsages = collector.events.filter((e) => e.type === "session.usage");
        const lastSessionUsage = sessionUsages[sessionUsages.length - 1];
        expect(lastSessionUsage?.type).toBe("session.usage");
        if (lastSessionUsage?.type === "session.usage") {
            expect(lastSessionUsage.usage.totalCostUsd).toBe(0.06);
        }

        await handle.close();
    });

    test("reports running background work from background_tasks_changed until the process exits", async () => {
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({ kind: "native", executablePath: "/usr/local/bin/claude" }),
        });
        const { events, callbacks } = createEventCollector();
        const handle = await driver.start(makeStartCtx(), callbacks);
        const ctrl = getLast();
        const pushTasks = async (tasks: Array<Record<string, unknown>>) => {
            ctrl.pushMessage({
                type: "system",
                subtype: "background_tasks_changed",
                tasks: tasks.map((task, i) => ({ task_id: `b${i}`, description: "", ...task })),
                uuid: crypto.randomUUID(),
                session_id: "s-bg",
            } as unknown as SDKMessage);
            await flushMicrotasks();
        };
        expect(handle.backgroundWork?.()).toEqual({ commands: 0, other: 0 });

        await pushTasks([
            { task_type: "local_bash" },
            { task_type: "local_agent" },
            { task_type: "local_bash", ambient: true },
        ]);
        expect(handle.backgroundWork?.()).toEqual({ commands: 1, other: 1 });
        expect(events.at(-1)).toEqual({
            type: "session.background",
            work: { commands: 1, other: 1 },
        });

        await pushTasks([]);
        expect(handle.backgroundWork?.()).toEqual({ commands: 0, other: 0 });

        await pushTasks([{ task_type: "local_bash" }]);
        expect(handle.backgroundWork?.()).toEqual({ commands: 1, other: 0 });
        ctrl.end();
        await flushMicrotasks();
        expect(handle.backgroundWork?.()).toEqual({ commands: 0, other: 0 });
        await handle.close();
    });

    test("ignores background work reported after the process exited", async () => {
        const fakeChild = createFakeChild(7778);
        const q = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn: q.queryFn,
            resolveExecutable: () => ({ kind: "native", executablePath: "/usr/local/bin/claude" }),
            spawnProcess: (() => fakeChild) as unknown as typeof import("child_process").spawn,
            stopProcessTree: async () => ({ status: "stopped" }),
        });
        const handle = await driver.start(makeStartCtx(), createEventCollector().callbacks);
        q.getLast().options?.spawnClaudeCodeProcess?.({
            command: "/usr/local/bin/claude",
            args: [],
            cwd: "/tmp/project",
            env: {},
            signal: new AbortController().signal,
        });
        fakeChild.emit("exit", 0, null);
        q.getLast().pushMessage({
            type: "system",
            subtype: "background_tasks_changed",
            tasks: [{ task_id: "b0", task_type: "local_bash", description: "" }],
            uuid: crypto.randomUUID(),
            session_id: "s-bg-late",
        } as unknown as SDKMessage);
        await flushMicrotasks();
        expect(handle.backgroundWork?.()).toEqual({ commands: 0, other: 0 });
        await handle.close();
    });

    test("reports context size from root messages only, and the limit of the root model", async () => {
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({ kind: "native", executablePath: "/usr/local/bin/claude" }),
        });
        const collector = createEventCollector();
        const handle = await driver.start(
            makeStartCtx({ resumeNativeSessionId: "s-context" }),
            collector.callbacks,
        );
        const ctrl = getLast();
        await handle.sendPrompt("Go");
        const start = (parent: string | null, inputTokens: number, model = "claude-opus-5") =>
            ctrl.pushMessage({
                type: "stream_event",
                session_id: "s-context",
                parent_tool_use_id: parent,
                uuid: crypto.randomUUID(),
                event: {
                    type: "message_start",
                    message: {
                        id: `msg_${inputTokens}`,
                        model,
                        usage: {
                            input_tokens: inputTokens,
                            cache_read_input_tokens: 40_000,
                            cache_creation_input_tokens: 2_000,
                            output_tokens: 0,
                        },
                    },
                },
            } as unknown as SDKMessage);
        start(null, 100);
        start("tu-subagent", 9_000);
        await flushMicrotasks();

        const usages = () =>
            collector.events.flatMap((e) => (e.type === "session.usage" ? [e.usage] : []));
        // A resumed session has no cumulative totals yet, but its context is already known. The
        // saved limit is dropped: the session may have resumed on another model.
        expect(usages()).toEqual([{ contextTokens: 42_100, contextWindowTokens: 0 }]);

        ctrl.pushMessage({
            type: "result",
            subtype: "success",
            is_error: false,
            session_id: "s-context",
            total_cost_usd: 0.05,
            usage: { input_tokens: 100, output_tokens: 40 },
            modelUsage: {
                "claude-haiku-5": { inputTokens: 5, outputTokens: 5, contextWindow: 200_000 },
                "claude-opus-5[1m]": {
                    inputTokens: 100,
                    outputTokens: 40,
                    contextWindow: 1_000_000,
                },
            },
            result: "ok",
        } as unknown as SDKMessage);
        await flushMicrotasks();
        expect(usages().at(-1)).toMatchObject({
            contextTokens: 42_100,
            contextWindowTokens: 1_000_000,
        });

        // Another model: its limit is unknown until its first result.
        start(null, 200, "claude-haiku-5");
        await flushMicrotasks();
        expect(usages().at(-1)).toMatchObject({ contextTokens: 42_200, contextWindowTokens: 0 });

        const compacted = (metadata: Record<string, unknown>) =>
            ctrl.pushMessage({
                type: "system",
                subtype: "compact_boundary",
                session_id: "s-context",
                uuid: crypto.randomUUID(),
                compact_metadata: { trigger: "manual", pre_tokens: 42_200, ...metadata },
            } as unknown as SDKMessage);
        compacted({ post_tokens: 6_000 });
        await flushMicrotasks();
        expect(usages().at(-1)?.contextTokens).toBe(6_000);
        compacted({});
        await flushMicrotasks();
        expect(usages().at(-1)?.contextTokens).toBe(0);

        start(null, 300, "claude-haiku-5");
        ctrl.pushMessage({
            type: "conversation_reset",
            trigger: "clear",
            session_id: "s-context",
            new_conversation_id: "s-context-2",
            uuid: crypto.randomUUID(),
        } as unknown as SDKMessage);
        await flushMicrotasks();
        expect(usages().at(-1)?.contextTokens).toBe(0);
        await handle.close();
    });

    test("canUseTool filters suggestions strictly to destination === 'session' and gates allow_session", async () => {
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({ kind: "native", executablePath: "/usr/local/bin/claude" }),
        });
        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);
        const canUseTool = getLast().options?.canUseTool;
        expect(canUseTool).toBeDefined();
        if (!canUseTool) return;

        // 1) Non-session suggestions (userSettings/projectSettings/localSettings) are stripped
        const nonSessionSuggestions: PermissionUpdate[] = [
            {
                type: "addRules",
                rules: [{ toolName: "Bash", ruleContent: "rm -rf" }],
                behavior: "allow",
                destination: "userSettings",
            },
            {
                type: "addRules",
                rules: [{ toolName: "Bash" }],
                behavior: "allow",
                destination: "projectSettings",
            },
            {
                type: "addRules",
                rules: [{ toolName: "Bash" }],
                behavior: "allow",
                destination: "localSettings",
            },
        ];

        const ac1 = new AbortController();
        const p1 = canUseTool(
            "Bash",
            { command: "git status" },
            {
                signal: ac1.signal,
                suggestions: nonSessionSuggestions,
                toolUseID: "tu-1",
                requestId: "req-1",
            },
        );
        await flushMicrotasks();

        const opened1 = collector.events.find(
            (e) => e.type === "request.opened" && e.request.requestId === "req-1",
        );
        expect(opened1?.type).toBe("request.opened");
        if (opened1?.type === "request.opened" && opened1.request.kind === "approval") {
            expect(opened1.request.options).toEqual(["allow_once", "deny"]);
        }

        // Attempting allow_session when not offered must reject
        await expectRejects(
            handle.respondRequest({ requestId: "req-1", decision: "allow_session" }),
            /Invalid decision/,
        );

        await handle.respondRequest({ requestId: "req-1", decision: "allow_once" });
        const res1 = await p1;
        expect(res1).toEqual({ behavior: "allow", toolUseID: "tu-1" });

        // 2) Mixed suggestions: only destination === "session" is kept and forwarded
        const sessionRule: PermissionUpdate = {
            type: "addRules",
            rules: [{ toolName: "Bash", ruleContent: "bun test*" }],
            behavior: "allow",
            destination: "session",
        };
        const ac2 = new AbortController();
        const p2 = canUseTool(
            "Bash",
            { command: "bun test" },
            {
                signal: ac2.signal,
                suggestions: [...nonSessionSuggestions, sessionRule],
                toolUseID: "tu-2",
                requestId: "req-2",
            },
        );
        await flushMicrotasks();

        const opened2 = collector.events.find(
            (e) => e.type === "request.opened" && e.request.requestId === "req-2",
        );
        expect(opened2?.type).toBe("request.opened");
        if (opened2?.type === "request.opened" && opened2.request.kind === "approval") {
            expect(opened2.request.options).toEqual(["allow_once", "allow_session", "deny"]);
        }

        await handle.respondRequest({ requestId: "req-2", decision: "allow_session" });
        const res2 = await p2;
        expect(res2).toEqual({
            behavior: "allow",
            updatedPermissions: [sessionRule],
            toolUseID: "tu-2",
        });

        await handle.close();
    });

    test("handles AskUserQuestion and ExitPlanMode (approve vs request changes)", async () => {
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({ kind: "native", executablePath: "/usr/local/bin/claude" }),
        });
        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);
        const canUseTool = getLast().options?.canUseTool;
        expect(canUseTool).toBeDefined();
        if (!canUseTool) return;

        // 1) AskUserQuestion
        const askInput = {
            questions: [
                {
                    header: "DB",
                    question: "Which database should we use?",
                    multiSelect: false,
                    options: [
                        { label: "SQLite", description: "Embedded file DB" },
                        { label: "Postgres", description: "Server DB" },
                    ],
                },
            ],
        };
        const askPromise = canUseTool("AskUserQuestion", askInput, {
            signal: new AbortController().signal,
            toolUseID: "tu-ask",
            requestId: "req-ask",
        });
        await flushMicrotasks();

        const askReq = collector.events.find(
            (e) => e.type === "request.opened" && e.request.requestId === "req-ask",
        );
        expect(askReq?.type).toBe("request.opened");
        if (askReq?.type === "request.opened") {
            expect(askReq.request.kind).toBe("user_input");
            if (askReq.request.kind === "user_input") {
                expect(askReq.request.questions).toHaveLength(1);
                expect(askReq.request.questions[0].header).toBe("DB");
            }
        }

        await handle.respondRequest({
            requestId: "req-ask",
            answers: { "Which database should we use?": "SQLite" },
        });
        const askResult = await askPromise;
        expect(askResult).toEqual({
            behavior: "allow",
            updatedInput: {
                ...askInput,
                answers: { "Which database should we use?": "SQLite" },
            },
            toolUseID: "tu-ask",
        });

        // 2) ExitPlanMode -> Approve
        const planInput = { plan: "# Plan\n1. Add driver\n2. Add tests" };
        const planApprovePromise = canUseTool("ExitPlanMode", planInput, {
            signal: new AbortController().signal,
            toolUseID: "tu-plan-1",
            requestId: "req-plan-1",
        });
        await flushMicrotasks();

        const proposedUpsert = collector.events.find(
            (e) => e.type === "item.upsert" && e.item.id === "plan:tu-plan-1",
        );
        expect(proposedUpsert?.type).toBe("item.upsert");
        if (
            proposedUpsert?.type === "item.upsert" &&
            proposedUpsert.item.kind === "proposed_plan"
        ) {
            expect(proposedUpsert.item.status).toBe("proposed");
            expect(proposedUpsert.item.markdown).toBe("# Plan\n1. Add driver\n2. Add tests");
        }

        const planApprovalReq = collector.events.find(
            (e) => e.type === "request.opened" && e.request.requestId === "req-plan-1",
        );
        expect(planApprovalReq?.type).toBe("request.opened");
        if (
            planApprovalReq?.type === "request.opened" &&
            planApprovalReq.request.kind === "approval"
        ) {
            expect(planApprovalReq.request.requestKind).toBe("plan");
            expect(planApprovalReq.request.options).toEqual(["allow_once", "deny"]);
        }

        await handle.respondRequest({ requestId: "req-plan-1", decision: "allow_once" });
        const planApproveRes = await planApprovePromise;
        expect(planApproveRes).toEqual({
            behavior: "allow",
            updatedInput: planInput,
            toolUseID: "tu-plan-1",
        });

        const approvedUpsert = [...collector.events]
            .reverse()
            .find((e) => e.type === "item.upsert" && e.item.id === "plan:tu-plan-1");
        if (
            approvedUpsert?.type === "item.upsert" &&
            approvedUpsert.item.kind === "proposed_plan"
        ) {
            expect(approvedUpsert.item.status).toBe("approved");
        }

        // 3) ExitPlanMode -> Request changes (deny with feedback)
        const planDenyPromise = canUseTool(
            "ExitPlanMode",
            { plan: "# Draft" },
            {
                signal: new AbortController().signal,
                toolUseID: "tu-plan-2",
                requestId: "req-plan-2",
            },
        );
        await flushMicrotasks();

        await handle.respondRequest({
            requestId: "req-plan-2",
            decision: "deny",
            feedback: "Split task 2 into smaller steps.",
        });
        const planDenyRes = await planDenyPromise;
        expect(planDenyRes).toEqual({
            behavior: "deny",
            message: "Split task 2 into smaller steps.",
            toolUseID: "tu-plan-2",
        });

        const rejectedUpsert = [...collector.events]
            .reverse()
            .find((e) => e.type === "item.upsert" && e.item.id === "plan:tu-plan-2");
        if (
            rejectedUpsert?.type === "item.upsert" &&
            rejectedUpsert.item.kind === "proposed_plan"
        ) {
            expect(rejectedUpsert.item.status).toBe("rejected");
        }

        await handle.close();
    });

    test("constructs native vs JS shim options and invokes resolved runtimePath inside spawnClaudeCodeProcess", async () => {
        const spawnedCalls: Array<{ command: string; args: string[] }> = [];
        const fakeSpawn = ((command: string, args: readonly string[]) => {
            spawnedCalls.push({ command, args: [...args] });
            return createFakeChild(4242);
        }) as unknown as typeof import("child_process").spawn;

        // 1) JS shim descriptor
        const jsQuery = createFakeQueryFn();
        const jsDriver = new ClaudeSdkDriver({
            queryFn: jsQuery.queryFn,
            resolveExecutable: () => ({
                kind: "js",
                scriptPath: "C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js",
                runtimeName: "node",
                runtimePath: "C:\\Program Files\\nodejs\\node.exe",
            }),
            spawnProcess: fakeSpawn,
            stopProcessTree: async () => ({ status: "stopped" }),
        });
        const jsCollector = createEventCollector();
        const jsHandle = await jsDriver.start(makeStartCtx(), jsCollector.callbacks);
        const jsOpts = jsQuery.getLast().options;

        expect(jsOpts?.executable).toBe("node");
        expect(jsOpts?.pathToClaudeCodeExecutable).toBe(
            "C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js",
        );

        // Invoke spawnClaudeCodeProcess as SDK would
        const spawnHook = jsOpts?.spawnClaudeCodeProcess;
        expect(spawnHook).toBeDefined();
        spawnHook?.({
            command: "node",
            args: [
                "C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js",
                "--output-format",
                "stream-json",
            ],
            cwd: "/tmp/project",
            env: {},
            signal: new AbortController().signal,
        } satisfies SpawnOptions);

        expect(spawnedCalls).toEqual([
            {
                command: "C:\\Program Files\\nodejs\\node.exe",
                args: [
                    "C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js",
                    "--output-format",
                    "stream-json",
                ],
            },
        ]);
        expect(jsHandle.getPid?.()).toBe(4242);
        expect(jsCollector.pids[0]?.pid).toBe(4242);
        await jsHandle.close();

        // 2) Native executable descriptor
        spawnedCalls.length = 0;
        const nativeQuery = createFakeQueryFn();
        const nativeDriver = new ClaudeSdkDriver({
            queryFn: nativeQuery.queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/opt/homebrew/bin/claude",
            }),
            spawnProcess: fakeSpawn,
            stopProcessTree: async () => ({ status: "stopped" }),
        });
        const nativeCollector = createEventCollector();
        const nativeHandle = await nativeDriver.start(makeStartCtx(), nativeCollector.callbacks);
        const nativeOpts = nativeQuery.getLast().options;

        expect(nativeOpts?.executable).toBeUndefined();
        expect(nativeOpts?.pathToClaudeCodeExecutable).toBe("/opt/homebrew/bin/claude");
        nativeOpts?.spawnClaudeCodeProcess?.({
            command: "/opt/homebrew/bin/claude",
            args: ["--output-format", "stream-json"],
            cwd: "/tmp/project",
            env: {},
            signal: new AbortController().signal,
        });
        expect(spawnedCalls[0]?.command).toBe("/opt/homebrew/bin/claude");
        await nativeHandle.close();
    });

    test("scrubs inherited Claude env, injects CLAUDE_CONFIG_DIR without touching HOME, maps launch options and resume", async () => {
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({ kind: "native", executablePath: "/usr/local/bin/claude" }),
            baseEnv: () => ({
                HOME: "/Users/owner",
                USER: "owner",
                CLAUDECODE: "1",
                CLAUDE_CODE_SESSION_ID: "outer-sess",
                CLAUDE_CODE_EFFORT: "high",
                CLAUDE_CODE_EFFORT_LEVEL: "low",
                CLAUDE_EFFORT: "high",
                CLAUDE_AGENT_SDK_VERSION: "0.0.1",
                ELECTRON_RUN_AS_NODE: "1",
            }),
        });

        // New launch with manual mode + non-default account override passed in ctx.env
        const h1 = await driver.start(
            makeStartCtx({
                env: {
                    PATH: "/usr/local/bin:/usr/bin:/bin",
                    TASKFLOW_API_URL: "http://127.0.0.1:4500",
                    TASKFLOW_API_TOKEN: "scoped-agent-token-123",
                    TASKFLOW_SESSION_ID: "session-1",
                    CLAUDE_CONFIG_DIR: "/Users/owner/.claude-work",
                },
                accountHomeDir: "/Users/owner/.claude-work",
                agentOptions: {
                    type: "claude",
                    model: "claude-opus-4-8",
                    effort: "high",
                    permissionMode: "manual",
                },
            }),
            createEventCollector().callbacks,
        );
        const opts1 = getLast().options;
        expect(opts1?.env?.HOME).toBe("/Users/owner");
        expect(opts1?.env?.CLAUDE_CONFIG_DIR).toBe("/Users/owner/.claude-work");
        expect(opts1?.env?.TASKFLOW_API_TOKEN).toBe("scoped-agent-token-123");
        expect(opts1?.env?.CLAUDECODE).toBeUndefined();
        expect(opts1?.env?.CLAUDE_CODE_SESSION_ID).toBeUndefined();
        expect(opts1?.env?.CLAUDE_CODE_EFFORT).toBeUndefined();
        expect(opts1?.env?.CLAUDE_CODE_EFFORT_LEVEL).toBeUndefined();
        expect(opts1?.env?.CLAUDE_EFFORT).toBeUndefined();
        expect(opts1?.env?.CLAUDE_AGENT_SDK_VERSION).toBeUndefined();
        expect(opts1?.env?.ELECTRON_RUN_AS_NODE).toBeUndefined();
        expect(opts1?.permissionMode).toBe("default");
        expect(opts1?.allowDangerouslySkipPermissions).toBeUndefined();
        expect(opts1?.model).toBe("claude-opus-4-8");
        expect(opts1?.effort).toBe("high");
        expect(opts1?.sessionId).toBe("00000000-0000-4000-8000-000000000001");
        expect(opts1?.resume).toBeUndefined();
        expect(opts1?.includePartialMessages).toBe(true);
        expect(opts1?.thinking).toEqual({ type: "adaptive", display: "summarized" });
        expect(opts1?.systemPrompt).toEqual({
            type: "preset",
            preset: "claude_code",
            append: "Follow Taskflow rules.",
        });
        await h1.close();

        // Built-in default account passes effective ~/.claude in accountHomeDir without
        // setting CLAUDE_CONFIG_DIR in ctx.env -> driver MUST NOT export CLAUDE_CONFIG_DIR!
        const hDefault = await driver.start(
            makeStartCtx({
                accountHomeDir: "/Users/owner/.claude",
                agentOptions: { type: "claude" },
            }),
            createEventCollector().callbacks,
        );
        const optsDefault = getLast().options;
        expect(optsDefault?.env?.HOME).toBe("/Users/owner");
        expect(optsDefault?.env?.CLAUDE_CONFIG_DIR).toBeUndefined();
        await hDefault.close();

        // Resume launch with bypassPermissions + ultracode
        const h2 = await driver.start(
            makeStartCtx({
                resumeNativeSessionId: "00000000-0000-4000-8000-000000009999",
                initialNativeSessionId: undefined,
                agentOptions: {
                    type: "claude",
                    effort: "ultracode",
                    permissionMode: "bypassPermissions",
                },
            }),
            createEventCollector().callbacks,
        );
        const opts2 = getLast().options;
        expect(opts2?.resume).toBe("00000000-0000-4000-8000-000000009999");
        expect(opts2?.sessionId).toBeUndefined();
        expect(opts2?.permissionMode).toBe("bypassPermissions");
        expect(opts2?.allowDangerouslySkipPermissions).toBe(true);
        expect(opts2?.settings).toEqual({ ultracode: true });
        await h2.close();
    });

    test("resuming a chat that never had a turn starts its conversation under the same id", async () => {
        const id = "00000000-0000-4000-8000-000000004321";
        for (const [resumeHasPriorTurns, expected] of [
            [false, { sessionId: id, resume: undefined }],
            [true, { sessionId: undefined, resume: id }],
            [undefined, { sessionId: undefined, resume: id }],
        ] as const) {
            const { queryFn, getLast } = createFakeQueryFn();
            const driver = new ClaudeSdkDriver({
                queryFn,
                resolveExecutable: () => ({
                    kind: "native",
                    executablePath: "/usr/local/bin/claude",
                }),
            });
            const handle = await driver.start(
                makeStartCtx({
                    resumeNativeSessionId: id,
                    initialNativeSessionId: undefined,
                    resumeHasPriorTurns,
                }),
                createEventCollector().callbacks,
            );
            const { sessionId, resume } = getLast().options ?? {};
            expect({ sessionId, resume }).toEqual(expected);
            await handle.close();
        }
    });

    test("setConfig updates model and permissionMode; force interrupt kills recorded PID via stopProcessTree", async () => {
        const stopped: Array<{ pid: number; registeredAt: string }> = [];
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({ kind: "native", executablePath: "/usr/local/bin/claude" }),
            spawnProcess: (() =>
                createFakeChild(8888)) as unknown as typeof import("child_process").spawn,
            stopProcessTree: async (pid, registeredAt) => {
                stopped.push({ pid, registeredAt });
                return { status: "stopped" };
            },
            interruptTimeoutMs: 50,
        });

        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);
        const ctrl = getLast();

        // Spawn child so PID 8888 is recorded
        ctrl.options?.spawnClaudeCodeProcess?.({
            command: "/usr/local/bin/claude",
            args: [],
            cwd: "/tmp/project",
            env: {},
            signal: new AbortController().signal,
        });

        await handle.setConfig?.({ model: "claude-sonnet-5", permissionMode: "acceptEdits" });
        expect(ctrl.setModelCalls).toEqual(["claude-sonnet-5"]);
        expect(ctrl.setPermissionModeCalls).toEqual(["acceptEdits"]);

        const configEvents = collector.events.filter((e) => e.type === "session.config");
        const lastConfig = configEvents[configEvents.length - 1];
        expect(lastConfig?.type).toBe("session.config");
        if (lastConfig?.type === "session.config") {
            expect(lastConfig.config.model).toBe("claude-sonnet-5");
            expect(lastConfig.config.permissionMode).toBe("acceptEdits");
        }

        // Graceful interrupt times out when hung
        ctrl.hangInterrupt = true;
        await expectRejects(handle.interrupt(), /timed out/i);

        // Force interrupt closes queryRuntime and stops recorded PID via stopProcessTree
        await handle.interrupt({ force: true });
        expect(ctrl.closed).toBe(true);
        expect(stopped).toHaveLength(1);
        expect(stopped[0].pid).toBe(8888);

        await handle.close();
    });

    describe("agent commands", () => {
        const COMMANDS = [
            {
                name: "compact",
                description: "Free up context",
                argumentHint: "<instructions>",
                builtin: true,
            },
            {
                name: "dataviz",
                description: "long text",
                menuDescription: "Chart guidance",
                argumentHint: "",
                builtin: true,
            },
            {
                name: "unslop",
                description: "Cut AI tells (user)",
                argumentHint: "",
                source: "user",
            },
            {
                name: "__remote-workflow",
                description: "internal",
                argumentHint: "",
                builtin: true,
            },
            {
                name: "agents",
                description: "(removed) Ask Claude",
                argumentHint: "",
                builtin: true,
            },
        ];

        function commandsChanged(commands: unknown[]): SDKMessage {
            return {
                type: "system",
                subtype: "commands_changed",
                commands,
                uuid: "00000000-0000-4000-8000-000000000701",
                session_id: "00000000-0000-4000-8000-000000000001",
            } as unknown as SDKMessage;
        }

        function commandsDriver(initPromise: Promise<Record<string, unknown>>) {
            const query = createFakeQueryFn(undefined, { initPromise });
            const driver = new ClaudeSdkDriver({
                queryFn: query.queryFn,
                resolveExecutable: () => ({
                    kind: "native",
                    executablePath: "/usr/local/bin/claude",
                }),
            });
            return { driver, getLast: query.getLast, collector: createEventCollector() };
        }

        test("lists commands and skills from initialization, without internal and removed ones", async () => {
            const { driver, collector } = commandsDriver(Promise.resolve({ commands: COMMANDS }));
            const handle = await driver.start(makeStartCtx(), collector.callbacks);

            expect(await handle.listCommands?.()).toEqual([
                {
                    name: "compact",
                    description: "Free up context",
                    argumentHint: "<instructions>",
                    kind: "command",
                },
                { name: "dataviz", description: "Chart guidance", kind: "command" },
                { name: "unslop", description: "Cut AI tells (user)", kind: "skill" },
            ]);
            await handle.close();
        });

        test("commands_changed replaces the whole list silently and skips malformed entries", async () => {
            const { driver, getLast, collector } = commandsDriver(
                Promise.resolve({ commands: COMMANDS }),
            );
            const handle = await driver.start(makeStartCtx(), collector.callbacks);
            const eventsBefore = collector.events.length;

            getLast().pushMessage(
                commandsChanged([
                    { description: "nameless", argumentHint: "" },
                    { name: "", description: "empty name", argumentHint: "" },
                    { name: "   ", description: "blank name", argumentHint: "" },
                    { name: "/compact", description: "slash in the name", argumentHint: "" },
                    null,
                    "compact",
                    {
                        name: "usage",
                        description: "Show usage",
                        argumentHint: "",
                        aliases: ["cost", 7, ""],
                        builtin: true,
                    },
                ]),
            );
            await flushMicrotasks();

            expect(await handle.listCommands?.()).toEqual([
                { name: "usage", description: "Show usage", aliases: ["cost"], kind: "command" },
            ]);
            expect(collector.events).toHaveLength(eventsBefore);
            await handle.close();
        });

        test("a name listed twice shows once, as the built-in that would run", async () => {
            const builtin = { name: "compact", description: "Built in", builtin: true };
            const custom = { name: "compact", description: "Custom" };
            const review = { name: "review", description: "Review" };
            for (const commands of [
                [builtin, custom, review],
                [custom, builtin, review],
            ]) {
                const { driver, collector } = commandsDriver(Promise.resolve({ commands }));
                const handle = await driver.start(makeStartCtx(), collector.callbacks);
                expect(await handle.listCommands?.()).toEqual([
                    { name: "compact", description: "Built in", kind: "command" },
                    { name: "review", description: "Review", kind: "skill" },
                ]);
                await handle.close();
            }
        });

        test("an update that arrives before initialization finishes wins over the initial list", async () => {
            for (const [update, expected] of [
                [
                    [{ name: "fresh", description: "New", argumentHint: "" }],
                    [{ name: "fresh", description: "New", kind: "skill" }],
                ],
                [[], []],
            ]) {
                const init = Promise.withResolvers<Record<string, unknown>>();
                const { driver, getLast, collector } = commandsDriver(init.promise);
                const starting = driver.start(makeStartCtx(), collector.callbacks);
                await flushMicrotasks();
                getLast().pushMessage(commandsChanged(update));
                await flushMicrotasks();
                init.resolve({ commands: COMMANDS });
                const handle = await starting;

                expect(await handle.listCommands?.()).toEqual(expected as SdkCommand[]);
                await handle.close();
            }
        });
    });

    test("waits for initializationResult before resolving start() and rejects without calling onExit on startup failure", async () => {
        let resolveInit: ((val: Record<string, unknown>) => void) | undefined;
        let rejectInit: ((err: Error) => void) | undefined;

        // 1) Startup does not resolve until initializationResult settles
        const pendingInit = new Promise<Record<string, unknown>>((resolve) => {
            resolveInit = resolve;
        });
        const q1 = createFakeQueryFn(undefined, { initPromise: pendingInit });
        const driver1 = new ClaudeSdkDriver({
            queryFn: q1.queryFn,
            resolveExecutable: () => ({ kind: "native", executablePath: "/usr/local/bin/claude" }),
        });
        const col1 = createEventCollector();
        let resolved = false;
        const startP = driver1.start(makeStartCtx(), col1.callbacks).then((h) => {
            resolved = true;
            return h;
        });
        await flushMicrotasks();
        expect(resolved).toBe(false);

        resolveInit?.({ current_permission_mode: "acceptEdits" });
        const h1 = await startP;
        expect(resolved).toBe(true);
        await h1.close();

        // 2) Failed resume startup rejects start() cleanly and does NOT fire onExit
        const failedInit = new Promise<Record<string, unknown>>((_resolve, reject) => {
            rejectInit = reject;
        });
        const q2 = createFakeQueryFn(undefined, { initPromise: failedInit });
        const driver2 = new ClaudeSdkDriver({
            queryFn: q2.queryFn,
            resolveExecutable: () => ({ kind: "native", executablePath: "/usr/local/bin/claude" }),
        });
        const col2 = createEventCollector();
        const resumeP = driver2.start(
            makeStartCtx({
                resumeNativeSessionId: "00000000-0000-4000-8000-deadbeefcafe",
                initialNativeSessionId: undefined,
            }),
            col2.callbacks,
        );
        await flushMicrotasks();
        q2.getLast().pushMessage({
            type: "result",
            subtype: "error_during_execution",
            is_error: true,
            errors: ["No conversation found with session ID: 00000000-0000-4000-8000-deadbeefcafe"],
            session_id: "00000000-0000-4000-8000-deadbeefcafe",
        } as unknown as SDKMessage);
        rejectInit?.(new Error("Query closed before response received"));
        await expectRejects(resumeP, /No conversation found with session ID/);
        await flushMicrotasks();
        expect(col2.exits).toHaveLength(0);
    });

    test("stops process tree BEFORE closing SDK transport on both force interrupt and close()", async () => {
        // 1) force interrupt ordering
        const order1: string[] = [];
        const q1 = createFakeQueryFn(undefined, {
            onClose: () => order1.push("query.close"),
        });
        const d1 = new ClaudeSdkDriver({
            queryFn: q1.queryFn,
            resolveExecutable: () => ({ kind: "native", executablePath: "/usr/local/bin/claude" }),
            spawnProcess: (() =>
                createFakeChild(5151)) as unknown as typeof import("child_process").spawn,
            stopProcessTree: async (pid) => {
                order1.push(`stopTree:${pid}`);
                return { status: "stopped" };
            },
        });
        const h1 = await d1.start(makeStartCtx(), createEventCollector().callbacks);
        q1.getLast().options?.spawnClaudeCodeProcess?.({
            command: "/usr/local/bin/claude",
            args: [],
            cwd: "/tmp/project",
            env: {},
            signal: new AbortController().signal,
        });
        await h1.interrupt({ force: true });
        expect(order1).toEqual(["stopTree:5151", "query.close"]);
        await h1.close();

        // 2) close() ordering
        const order2: string[] = [];
        const q2 = createFakeQueryFn(undefined, {
            onClose: () => order2.push("query.close"),
        });
        const d2 = new ClaudeSdkDriver({
            queryFn: q2.queryFn,
            resolveExecutable: () => ({ kind: "native", executablePath: "/usr/local/bin/claude" }),
            spawnProcess: (() =>
                createFakeChild(6262)) as unknown as typeof import("child_process").spawn,
            stopProcessTree: async (pid) => {
                order2.push(`stopTree:${pid}`);
                return { status: "stopped" };
            },
        });
        const h2 = await d2.start(makeStartCtx(), createEventCollector().callbacks);
        q2.getLast().options?.spawnClaudeCodeProcess?.({
            command: "/usr/local/bin/claude",
            args: [],
            cwd: "/tmp/project",
            env: {},
            signal: new AbortController().signal,
        });
        await h2.close();
        expect(order2).toEqual(["stopTree:6262", "query.close"]);
    });

    test("queues follow-up prompts one turn at a time so Claude cannot merge them into one result", async () => {
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({ kind: "native", executablePath: "/usr/local/bin/claude" }),
        });
        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);
        const ctrl = getLast();

        // Send three prompts while turn 1 is still active
        await handle.sendPrompt("First");
        await handle.sendPrompt("Second");
        await handle.sendPrompt("Third");
        await flushMicrotasks();

        // Only the first prompt has been pushed to Claude so far
        expect(ctrl.prompts).toHaveLength(1);
        expect(collector.events.filter((e) => e.type === "turn.started")).toHaveLength(1);

        // Completing turn 1 dispatches turn 2
        ctrl.pushMessage({
            type: "result",
            subtype: "success",
            is_error: false,
            session_id: "s1",
            total_cost_usd: 0.01,
            usage: { input_tokens: 10, output_tokens: 5 },
            modelUsage: {},
            result: "R1",
        } as unknown as SDKMessage);
        await flushMicrotasks();
        expect(ctrl.prompts).toHaveLength(2);
        expect(collector.events.filter((e) => e.type === "turn.started")).toHaveLength(2);
        expect(collector.events.filter((e) => e.type === "turn.completed")).toHaveLength(1);

        // Completing turn 2 dispatches turn 3
        ctrl.pushMessage({
            type: "result",
            subtype: "success",
            is_error: false,
            session_id: "s1",
            total_cost_usd: 0.02,
            usage: { input_tokens: 12, output_tokens: 6 },
            modelUsage: {},
            result: "R2",
        } as unknown as SDKMessage);
        await flushMicrotasks();
        expect(ctrl.prompts).toHaveLength(3);
        expect(collector.events.filter((e) => e.type === "turn.started")).toHaveLength(3);

        // Completing turn 3 leaves no phantom running turn
        ctrl.pushMessage({
            type: "result",
            subtype: "success",
            is_error: false,
            session_id: "s1",
            total_cost_usd: 0.03,
            usage: { input_tokens: 14, output_tokens: 7 },
            modelUsage: {},
            result: "R3",
        } as unknown as SDKMessage);
        await flushMicrotasks();
        expect(collector.events.filter((e) => e.type === "turn.started")).toHaveLength(3);
        expect(collector.events.filter((e) => e.type === "turn.completed")).toHaveLength(3);

        await handle.close();
    });

    test("omits cumulative prior cost on first resumed turn, preserves Grep content-mode matches, and publishes mid-turn status permissionMode changes", async () => {
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({ kind: "native", executablePath: "/usr/local/bin/claude" }),
        });
        const collector = createEventCollector();
        const handle = await driver.start(
            makeStartCtx({
                resumeNativeSessionId: "00000000-0000-4000-8000-000000001234",
                initialNativeSessionId: undefined,
                agentOptions: { type: "claude", permissionMode: "plan" },
            }),
            collector.callbacks,
        );
        const ctrl = getLast();

        await handle.sendPrompt("Search and switch mode");

        // Mid-turn system/status permissionMode change (e.g. leaving plan mode)
        ctrl.pushMessage({
            type: "system",
            subtype: "status",
            status: null,
            permissionMode: "acceptEdits",
            session_id: "00000000-0000-4000-8000-000000001234",
            uuid: "00000000-0000-4000-8000-000000000301",
        } as unknown as SDKMessage);

        // Grep in content mode where structured.filenames is [] and content holds the matches
        ctrl.pushMessage({
            type: "assistant",
            session_id: "00000000-0000-4000-8000-000000001234",
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000302",
            message: {
                id: "msg_grep",
                content: [
                    {
                        type: "tool_use",
                        id: "tu-grep-content",
                        name: "Grep",
                        input: { pattern: "needle", output_mode: "content" },
                    },
                ],
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "user",
            session_id: "00000000-0000-4000-8000-000000001234",
            parent_tool_use_id: null,
            tool_use_result: {
                mode: "content",
                numFiles: 1,
                numLines: 2,
                filenames: [],
                content: "src/foo.ts:10:const needle = 1;\nsrc/foo.ts:20:return needle;",
            },
            message: {
                role: "user",
                content: [
                    {
                        type: "tool_result",
                        tool_use_id: "tu-grep-content",
                        content: "src/foo.ts:10:const needle = 1;\nsrc/foo.ts:20:return needle;",
                    },
                ],
            },
        } as unknown as SDKMessage);

        // First resumed turn result carries prior cumulative spend ($1.50) + per-turn usage (30/15)
        ctrl.pushMessage({
            type: "result",
            subtype: "success",
            is_error: false,
            session_id: "00000000-0000-4000-8000-000000001234",
            total_cost_usd: 1.5,
            usage: { input_tokens: 30, output_tokens: 15 },
            modelUsage: {
                "claude-sonnet-5": {
                    inputTokens: 5000,
                    outputTokens: 2000,
                    cacheReadInputTokens: 0,
                    cacheCreationInputTokens: 0,
                },
            },
            result: "Found it",
        } as unknown as SDKMessage);
        await flushMicrotasks();

        // Mid-turn permissionMode published
        const configEvents = collector.events.filter((e) => e.type === "session.config");
        const lastConfig = configEvents[configEvents.length - 1];
        expect(lastConfig?.type).toBe("session.config");
        if (lastConfig?.type === "session.config") {
            expect(lastConfig.config.permissionMode).toBe("acceptEdits");
        }

        // Grep content-mode matches preserved
        const grepUpsert = [...collector.events]
            .reverse()
            .find((e) => e.type === "item.upsert" && e.item.id === "tu-grep-content");
        expect(grepUpsert?.type).toBe("item.upsert");
        if (grepUpsert?.type === "item.upsert" && grepUpsert.item.kind === "file_search") {
            expect(grepUpsert.item.matches).toEqual([
                { path: "src/foo.ts", line: 10, preview: "const needle = 1;" },
                { path: "src/foo.ts", line: 20, preview: "return needle;" },
            ]);
            expect(grepUpsert.item.totalMatches).toBe(2);
        }

        // Resumed turn 1 omits totalCostUsd (unknown prior baseline) and uses per-turn tokens,
        // while session.usage emitted AFTER turn.completed holds cumulative session totals
        const turn1DoneIdx = collector.events.findIndex((e) => e.type === "turn.completed");
        let sessionUsageIdx = -1;
        for (let i = collector.events.length - 1; i >= 0; i -= 1) {
            if (collector.events[i].type === "session.usage") {
                sessionUsageIdx = i;
                break;
            }
        }
        expect(turn1DoneIdx).toBeGreaterThanOrEqual(0);
        expect(sessionUsageIdx).toBeGreaterThan(turn1DoneIdx);
        const turn1Done = collector.events[turn1DoneIdx];
        if (turn1Done.type === "turn.completed") {
            expect(turn1Done.usage).toEqual({ inputTokens: 30, outputTokens: 15 });
        }
        const sessionUsage = collector.events[sessionUsageIdx];
        if (sessionUsage.type === "session.usage") {
            expect(sessionUsage.usage).toEqual({
                inputTokens: 5000,
                outputTokens: 2000,
                cacheReadTokens: 0,
                cacheWriteTokens: 0,
                totalCostUsd: 1.5,
            });
        }

        await handle.close();
    });

    test("propagates close() process-tree failure, allows retry, and deduplicates in-flight tree stop", async () => {
        let stopCalls = 0;
        let shouldFail = true;
        const q = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn: q.queryFn,
            resolveExecutable: () => ({ kind: "native", executablePath: "/usr/local/bin/claude" }),
            spawnProcess: (() =>
                createFakeChild(7171)) as unknown as typeof import("child_process").spawn,
            stopProcessTree: async () => {
                stopCalls += 1;
                if (shouldFail) {
                    return { status: "failed", error: "descendant 7172 still running" };
                }
                return { status: "stopped" };
            },
        });

        const handle = await driver.start(makeStartCtx(), createEventCollector().callbacks);
        q.getLast().options?.spawnClaudeCodeProcess?.({
            command: "/usr/local/bin/claude",
            args: [],
            cwd: "/tmp/project",
            env: {},
            signal: new AbortController().signal,
        });

        await expectRejects(handle.close(), /descendant 7172 still running/);
        expect(stopCalls).toBe(1);

        // Retry succeeds once descendant stops
        shouldFail = false;
        await handle.close();
        expect(stopCalls).toBe(2);
    });

    test("times out a stalled initialization handshake and cleans up the child tree", async () => {
        const stoppedPids: number[] = [];
        const stalledInit = new Promise<Record<string, unknown>>(() => {});
        const q = createFakeQueryFn(undefined, { initPromise: stalledInit });
        const driver = new ClaudeSdkDriver({
            queryFn: q.queryFn,
            resolveExecutable: () => ({ kind: "native", executablePath: "/usr/local/bin/claude" }),
            spawnProcess: (() =>
                createFakeChild(9090)) as unknown as typeof import("child_process").spawn,
            stopProcessTree: async (pid) => {
                stoppedPids.push(pid);
                return { status: "stopped" };
            },
            initTimeoutMs: 40,
        });
        const collector = createEventCollector();
        const startP = driver.start(makeStartCtx(), collector.callbacks);
        await flushMicrotasks();
        q.getLast().options?.spawnClaudeCodeProcess?.({
            command: "/usr/local/bin/claude",
            args: [],
            cwd: "/tmp/project",
            env: {},
            signal: new AbortController().signal,
        });

        await expectRejects(startP, /initialization timed out/i);
        expect(stoppedPids).toEqual([9090]);
        expect(collector.exits).toHaveLength(0);
    });

    test("a start may be given more time than the driver's own limit", async () => {
        const initPromise = Bun.sleep(80).then((): Record<string, unknown> => ({}));
        const q = createFakeQueryFn(undefined, { initPromise });
        const driver = new ClaudeSdkDriver({
            queryFn: q.queryFn,
            resolveExecutable: () => ({ kind: "native", executablePath: "/usr/local/bin/claude" }),
            initTimeoutMs: 20,
        });
        const collector = createEventCollector();
        const handle = await driver.start(
            makeStartCtx({ startTimeoutMs: 5_000 }),
            collector.callbacks,
        );
        expect(collector.exits).toHaveLength(0);
        await handle.close();
    });

    test("publishes partial setConfig updates when a later field fails, preserves cumulative usage across turn-2 stream deltas, reconciles Write updates and Grep count paths", async () => {
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({ kind: "native", executablePath: "/usr/local/bin/claude" }),
        });
        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);
        const ctrl = getLast();

        // 1) Partial setConfig: setModel succeeds, setPermissionMode fails -> model change still published
        ctrl.failPermissionModeError = new Error("auto mode not allowed");
        await expectRejects(
            handle.setConfig?.({
                model: "claude-opus-4-8",
                permissionMode: "auto",
            }) ?? Promise.resolve(),
            /auto mode not allowed/,
        );
        const configEvents = collector.events.filter((e) => e.type === "session.config");
        const lastConfig = configEvents[configEvents.length - 1];
        expect(lastConfig?.type).toBe("session.config");
        if (lastConfig?.type === "session.config") {
            expect(lastConfig.config.model).toBe("claude-opus-4-8");
            expect(lastConfig.config.permissionMode).toBeUndefined();
        }

        // 2) Turn 1 establishes cumulative usage (100 input, 40 output, $0.05)
        await handle.sendPrompt("Turn 1");
        ctrl.pushMessage({
            type: "result",
            subtype: "success",
            is_error: false,
            session_id: "s-usage",
            total_cost_usd: 0.05,
            usage: { input_tokens: 100, output_tokens: 40 },
            modelUsage: {
                "claude-opus-4-8": {
                    inputTokens: 100,
                    outputTokens: 40,
                    cacheReadInputTokens: 0,
                    cacheCreationInputTokens: 0,
                },
            },
            result: "ok",
        } as unknown as SDKMessage);
        await flushMicrotasks();

        // 3) Turn 2 streams message_start (7 input) + message_delta (1 output):
        // cumulative session.usage must NOT regress below 100/40!
        await handle.sendPrompt("Turn 2");
        ctrl.pushMessage({
            type: "stream_event",
            session_id: "s-usage",
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000401",
            event: {
                type: "message_start",
                message: { id: "msg_t2", usage: { input_tokens: 7, output_tokens: 0 } },
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "stream_event",
            session_id: "s-usage",
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000402",
            event: {
                type: "message_delta",
                delta: {},
                usage: { output_tokens: 1 },
            },
        } as unknown as SDKMessage);

        // 4) Write overwriting an existing file reconciles to operation: "edit" + patch counts
        //    AND Grep count mode preserves valid file paths (not "src/file.ts:3")
        ctrl.pushMessage({
            type: "assistant",
            session_id: "s-usage",
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000403",
            message: {
                id: "msg_t2",
                content: [
                    {
                        type: "tool_use",
                        id: "tu-write-upd",
                        name: "Write",
                        input: {
                            file_path: "/tmp/project/existing.ts",
                            content: "line1\nline2-new\nline3\n",
                        },
                    },
                    {
                        type: "tool_use",
                        id: "tu-grep-count",
                        name: "Grep",
                        input: { pattern: "foo", output_mode: "count" },
                    },
                ],
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "user",
            session_id: "s-usage",
            parent_tool_use_id: null,
            tool_use_result: {
                type: "update",
                filePath: "/tmp/project/existing.ts",
                content: "line1\nline2-new\nline3\n",
                originalFile: "line1\nline2-old\nline3\n",
                structuredPatch: [
                    {
                        oldStart: 1,
                        oldLines: 3,
                        newStart: 1,
                        newLines: 3,
                        lines: [" line1", "-line2-old", "+line2-new", " line3"],
                    },
                ],
            },
            message: {
                role: "user",
                content: [{ type: "tool_result", tool_use_id: "tu-write-upd", content: "Updated" }],
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "user",
            session_id: "s-usage",
            parent_tool_use_id: null,
            tool_use_result: {
                mode: "count",
                numFiles: 2,
                numMatches: 5,
                filenames: [],
                content: "src/file.ts:3\nsrc/other.ts:2",
            },
            message: {
                role: "user",
                content: [
                    {
                        type: "tool_result",
                        tool_use_id: "tu-grep-count",
                        content: "src/file.ts:3\nsrc/other.ts:2",
                    },
                ],
            },
        } as unknown as SDKMessage);

        await flushMicrotasks();

        // Verify live session.usage never regressed below turn 1 cumulative totals
        const usageEvents = collector.events.filter((e) => e.type === "session.usage");
        const latestUsage = usageEvents[usageEvents.length - 1];
        expect(latestUsage?.type).toBe("session.usage");
        if (latestUsage?.type === "session.usage") {
            expect(latestUsage.usage.inputTokens).toBeGreaterThanOrEqual(100);
            expect(latestUsage.usage.outputTokens).toBeGreaterThanOrEqual(40);
            expect(latestUsage.usage.totalCostUsd).toBe(0.05);
        }

        // Verify Write update reconciled to edit with exact patch additions/deletions/diff
        const writeUpsert = [...collector.events]
            .reverse()
            .find((e) => e.type === "item.upsert" && e.item.id === "tu-write-upd");
        expect(writeUpsert?.type).toBe("item.upsert");
        if (writeUpsert?.type === "item.upsert" && writeUpsert.item.kind === "file_change") {
            expect(writeUpsert.item.operation).toBe("edit");
            expect(writeUpsert.item.additions).toBe(1);
            expect(writeUpsert.item.deletions).toBe(1);
            expect(writeUpsert.item.diff).toContain("-line2-old");
            expect(writeUpsert.item.diff).toContain("+line2-new");
        }

        // Verify Grep count mode preserves clean file paths (no ":3" suffix) and totalMatches: 5
        const grepCountUpsert = [...collector.events]
            .reverse()
            .find((e) => e.type === "item.upsert" && e.item.id === "tu-grep-count");
        expect(grepCountUpsert?.type).toBe("item.upsert");
        if (
            grepCountUpsert?.type === "item.upsert" &&
            grepCountUpsert.item.kind === "file_search"
        ) {
            expect(grepCountUpsert.item.matches).toEqual([
                { path: "src/file.ts" },
                { path: "src/other.ts" },
            ]);
            expect(grepCountUpsert.item.totalMatches).toBe(5);
        }

        await handle.close();
    });

    test("overlapping close() awaits active tree stop even after child emits exit", async () => {
        let releaseStopTree: (() => void) | undefined;
        let stopCalls = 0;
        const fakeChild = createFakeChild(7777);
        const q = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn: q.queryFn,
            resolveExecutable: () => ({ kind: "native", executablePath: "/usr/local/bin/claude" }),
            spawnProcess: (() => fakeChild) as unknown as typeof import("child_process").spawn,
            stopProcessTree: async () => {
                stopCalls += 1;
                await new Promise<void>((resolve) => {
                    releaseStopTree = resolve;
                });
                return { status: "stopped" };
            },
        });

        const handle = await driver.start(makeStartCtx(), createEventCollector().callbacks);
        q.getLast().options?.spawnClaudeCodeProcess?.({
            command: "/usr/local/bin/claude",
            args: [],
            cwd: "/tmp/project",
            env: {},
            signal: new AbortController().signal,
        });

        // Start force interrupt (captures tree and waits on descendants)
        const forceP = handle.interrupt({ force: true });
        await flushMicrotasks();
        expect(stopCalls).toBe(1);

        // Parent exits while descendants are still stopping
        fakeChild.emit("exit", 0, null);

        // Overlapping close() must NOT resolve before stopProcessTree finishes
        let closeDone = false;
        const closeP = handle.close().then(() => {
            closeDone = true;
        });
        await flushMicrotasks();
        expect(closeDone).toBe(false);

        releaseStopTree?.();
        await Promise.all([forceP, closeP]);
        expect(closeDone).toBe(true);
        expect(stopCalls).toBe(1);
    });

    test("keeps background Bash commands running until task_notification settles, scopes idle interrupt, and parses Windows Grep paths", async () => {
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({ kind: "native", executablePath: "/usr/local/bin/claude" }),
        });
        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);
        const ctrl = getLast();

        // 1) Idle interrupt must NOT poison a subsequent turn's unrelated error
        await handle.interrupt();
        await handle.sendPrompt("Run background build and search");
        await flushMicrotasks();

        ctrl.pushMessage({
            type: "assistant",
            session_id: "s-bg",
            parent_tool_use_id: null,
            user_message_uuid: ctrl.prompts[0]?.uuid,
            uuid: "00000000-0000-4000-8000-000000000501",
            message: {
                id: "msg_bg",
                content: [
                    {
                        type: "tool_use",
                        id: "tu-bash-bg",
                        name: "Bash",
                        input: { command: "bun run build", run_in_background: true },
                    },
                    {
                        type: "tool_use",
                        id: "tu-grep-win",
                        name: "Grep",
                        input: { pattern: "needle", output_mode: "content" },
                    },
                ],
            },
        } as unknown as SDKMessage);

        // Initial tool_result acknowledges background launch -> stays running!
        ctrl.pushMessage({
            type: "user",
            session_id: "s-bg",
            parent_tool_use_id: null,
            tool_use_result: {
                stdout: "",
                stderr: "",
                interrupted: false,
                backgroundTaskId: "bg-task-42",
            },
            message: {
                role: "user",
                content: [
                    {
                        type: "tool_result",
                        tool_use_id: "tu-bash-bg",
                        content: "Command running in background with ID: bg-task-42",
                    },
                ],
            },
        } as unknown as SDKMessage);

        // Windows drive-qualified path in Grep content mode
        ctrl.pushMessage({
            type: "user",
            session_id: "s-bg",
            parent_tool_use_id: null,
            tool_use_result: {
                mode: "content",
                numFiles: 1,
                numLines: 1,
                filenames: [],
                content: "C:\\repo\\file.ts:42:const needle: string = 'ok';",
            },
            message: {
                role: "user",
                content: [
                    {
                        type: "tool_result",
                        tool_use_id: "tu-grep-win",
                        content: "C:\\repo\\file.ts:42:const needle: string = 'ok';",
                    },
                ],
            },
        } as unknown as SDKMessage);
        await flushMicrotasks();

        const runningBg = [...collector.events]
            .reverse()
            .find((e) => e.type === "item.upsert" && e.item.id === "tu-bash-bg");
        expect(runningBg?.type).toBe("item.upsert");
        if (runningBg?.type === "item.upsert" && runningBg.item.kind === "command_execution") {
            expect(runningBg.item.status).toBe("running");
            expect(runningBg.item.exitCode).toBeNull();
        }

        // Later task_notification reports failure -> settles command as failed
        ctrl.pushMessage({
            type: "system",
            subtype: "task_notification",
            task_id: "bg-task-42",
            tool_use_id: "tu-bash-bg",
            status: "failed",
            output_file: "/tmp/bg.log",
            summary: "Build failed with exit code 2",
            uuid: "00000000-0000-4000-8000-000000000502",
            session_id: "s-bg",
        } as unknown as SDKMessage);

        // Unrelated API error on this turn must be reported as "failed" with its message, NOT "interrupted"
        ctrl.pushMessage({
            type: "result",
            subtype: "error_during_execution",
            is_error: true,
            errors: ["API overloaded"],
            total_cost_usd: 0.01,
            usage: { input_tokens: 10, output_tokens: 5 },
            modelUsage: {},
            session_id: "s-bg",
        } as unknown as SDKMessage);
        await flushMicrotasks();

        const settledBg = [...collector.events]
            .reverse()
            .find((e) => e.type === "item.upsert" && e.item.id === "tu-bash-bg");
        if (settledBg?.type === "item.upsert" && settledBg.item.kind === "command_execution") {
            expect(settledBg.item.status).toBe("failed");
            expect(settledBg.item.exitCode).toBe(2);
            expect(settledBg.item.output).toContain("Build failed with exit code 2");
        }

        const winGrep = [...collector.events]
            .reverse()
            .find((e) => e.type === "item.upsert" && e.item.id === "tu-grep-win");
        if (winGrep?.type === "item.upsert" && winGrep.item.kind === "file_search") {
            expect(winGrep.item.matches).toEqual([
                { path: "C:\\repo\\file.ts", line: 42, preview: "const needle: string = 'ok';" },
            ]);
        }

        const turnDone = collector.events.find((e) => e.type === "turn.completed");
        expect(turnDone?.type).toBe("turn.completed");
        if (turnDone?.type === "turn.completed") {
            expect(turnDone.status).toBe("failed");
            expect(turnDone.error).toBe("API overloaded");
        }

        await handle.close();
    });

    test("defers onExit until force-interrupt tree stop finishes and preserves failed teardown across close() retries after parent exits", async () => {
        // 1) Stream ends while force interrupt's tree stop is still running -> onExit MUST wait
        let releaseTreeStop: (() => void) | undefined;
        const child1 = createFakeChild(8181);
        const q1 = createFakeQueryFn();
        const d1 = new ClaudeSdkDriver({
            queryFn: q1.queryFn,
            resolveExecutable: () => ({ kind: "native", executablePath: "/usr/local/bin/claude" }),
            spawnProcess: (() => child1) as unknown as typeof import("child_process").spawn,
            stopProcessTree: async () => {
                await new Promise<void>((resolve) => {
                    releaseTreeStop = resolve;
                });
                return { status: "stopped" };
            },
        });
        const col1 = createEventCollector();
        const h1 = await d1.start(makeStartCtx(), col1.callbacks);
        q1.getLast().options?.spawnClaudeCodeProcess?.({
            command: "/usr/local/bin/claude",
            args: [],
            cwd: "/tmp/project",
            env: {},
            signal: new AbortController().signal,
        });

        const forceP = h1.interrupt({ force: true });
        await flushMicrotasks();
        // Parent exits and SDK stream ends BEFORE descendants stop
        child1.emit("exit", 0, null);
        q1.getLast().end();
        await flushMicrotasks();
        expect(col1.exits).toHaveLength(0);

        releaseTreeStop?.();
        await forceP;
        await flushMicrotasks();
        expect(col1.exits).toHaveLength(1);

        // 2) Failed tree stop after parent exits MUST stay failed on close() retry
        const child2 = createFakeChild(8282);
        const q2 = createFakeQueryFn();
        const d2 = new ClaudeSdkDriver({
            queryFn: q2.queryFn,
            resolveExecutable: () => ({ kind: "native", executablePath: "/usr/local/bin/claude" }),
            spawnProcess: (() => child2) as unknown as typeof import("child_process").spawn,
            stopProcessTree: async () => {
                child2.emit("exit", 0, null);
                return { status: "failed", error: "descendant 8283 still running" };
            },
        });
        const h2 = await d2.start(makeStartCtx(), createEventCollector().callbacks);
        q2.getLast().options?.spawnClaudeCodeProcess?.({
            command: "/usr/local/bin/claude",
            args: [],
            cwd: "/tmp/project",
            env: {},
            signal: new AbortController().signal,
        });

        await expectRejects(h2.close(), /descendant 8283 still running/);
        await expectRejects(h2.close(), /descendant 8283 still running/);
    });

    test("settles subagent backgroundEndsWithFinalResponse commands when subagent finishes and skips Grep context rows and separators", async () => {
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({ kind: "native", executablePath: "/usr/local/bin/claude" }),
        });
        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);
        const ctrl = getLast();

        await handle.sendPrompt("Run subagent and grep with context");
        await flushMicrotasks();

        // Parent spawns Agent tool call, subagent spawns background Bash with backgroundEndsWithFinalResponse
        ctrl.pushMessage({
            type: "assistant",
            session_id: "s-sub",
            parent_tool_use_id: null,
            user_message_uuid: ctrl.prompts[0]?.uuid,
            uuid: "00000000-0000-4000-8000-000000000601",
            message: {
                id: "msg_parent",
                content: [
                    { type: "tool_use", id: "tu-agent", name: "Agent", input: { prompt: "check" } },
                    {
                        type: "tool_use",
                        id: "tu-grep-ctx",
                        name: "Grep",
                        input: { pattern: "needle", output_mode: "content", "-C": 1 },
                    },
                ],
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "assistant",
            session_id: "s-sub",
            parent_tool_use_id: "tu-agent",
            uuid: "00000000-0000-4000-8000-000000000602",
            message: {
                id: "msg_child",
                content: [
                    {
                        type: "tool_use",
                        id: "tu-sub-bash",
                        name: "Bash",
                        input: { command: "bun dev", run_in_background: true },
                    },
                ],
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "user",
            session_id: "s-sub",
            parent_tool_use_id: "tu-agent",
            tool_use_result: {
                stdout: "",
                stderr: "",
                interrupted: false,
                backgroundTaskId: "bg-sub-1",
                backgroundEndsWithFinalResponse: true,
            },
            message: {
                role: "user",
                content: [
                    {
                        type: "tool_result",
                        tool_use_id: "tu-sub-bash",
                        content: "Running in background",
                    },
                ],
            },
        } as unknown as SDKMessage);

        // Grep content mode with context rows and "--" separators
        ctrl.pushMessage({
            type: "user",
            session_id: "s-sub",
            parent_tool_use_id: null,
            tool_use_result: {
                mode: "content",
                numFiles: 1,
                numMatches: 2,
                filenames: [],
                content:
                    "src/file.ts-41-10:15:00 before\nsrc/file.ts:42:match one\nsrc/file.ts-43-after\n--\nsrc/foo-12-bar.ts:90:match two",
            },
            message: {
                role: "user",
                content: [
                    {
                        type: "tool_result",
                        tool_use_id: "tu-grep-ctx",
                        content:
                            "src/file.ts-41-10:15:00 before\nsrc/file.ts:42:match one\nsrc/file.ts-43-after\n--\nsrc/foo-12-bar.ts:90:match two",
                    },
                ],
            },
        } as unknown as SDKMessage);
        await flushMicrotasks();

        // Subagent command is still running until owning subagent finishes
        const beforeFinish = [...collector.events]
            .reverse()
            .find((e) => e.type === "item.upsert" && e.item.id === "tu-sub-bash");
        if (
            beforeFinish?.type === "item.upsert" &&
            beforeFinish.item.kind === "command_execution"
        ) {
            expect(beforeFinish.item.status).toBe("running");
        }

        // Owning Agent tool completes -> settles subagent's backgroundEndsWithFinalResponse Bash
        ctrl.pushMessage({
            type: "user",
            session_id: "s-sub",
            parent_tool_use_id: null,
            message: {
                role: "user",
                content: [
                    { type: "tool_result", tool_use_id: "tu-agent", content: "Subagent finished" },
                ],
            },
        } as unknown as SDKMessage);
        await flushMicrotasks();

        const afterFinish = [...collector.events]
            .reverse()
            .find((e) => e.type === "item.upsert" && e.item.id === "tu-sub-bash");
        expect(afterFinish?.type).toBe("item.upsert");
        if (afterFinish?.type === "item.upsert" && afterFinish.item.kind === "command_execution") {
            expect(afterFinish.item.status).toBe("failed");
            expect(afterFinish.item.exitCode).toBeNull();
            expect(afterFinish.item.output).toMatch(/stopped/i);
        }

        // Grep matches exclude context rows and "--" separators
        const grepCtx = [...collector.events]
            .reverse()
            .find((e) => e.type === "item.upsert" && e.item.id === "tu-grep-ctx");
        expect(grepCtx?.type).toBe("item.upsert");
        if (grepCtx?.type === "item.upsert" && grepCtx.item.kind === "file_search") {
            expect(grepCtx.item.matches).toEqual([
                { path: "src/file.ts", line: 42, preview: "match one" },
                { path: "src/foo-12-bar.ts", line: 90, preview: "match two" },
            ]);
            expect(grepCtx.item.totalMatches).toBe(2);
        }

        // Unnumbered content-mode Grep (-n: false) parses path + preview cleanly
        ctrl.pushMessage({
            type: "assistant",
            session_id: "s-sub",
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000603",
            message: {
                id: "msg_grep_nonum",
                content: [
                    {
                        type: "tool_use",
                        id: "tu-grep-nonum",
                        name: "Grep",
                        input: { pattern: "needle", output_mode: "content", "-n": false },
                    },
                ],
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "user",
            session_id: "s-sub",
            parent_tool_use_id: null,
            tool_use_result: {
                mode: "content",
                numFiles: 2,
                numMatches: 2,
                filenames: [],
                content: "src/file.ts:const needle = 1;\nC:\\repo\\win.ts:needle here",
            },
            message: {
                role: "user",
                content: [
                    {
                        type: "tool_result",
                        tool_use_id: "tu-grep-nonum",
                        content: "src/file.ts:const needle = 1;\nC:\\repo\\win.ts:needle here",
                    },
                ],
            },
        } as unknown as SDKMessage);

        // Resetting model to empty string publishes explicit model: "" reset that survives JSON serialization
        await handle.setConfig?.({ model: "claude-sonnet-5" });
        await handle.setConfig?.({ model: "" });
        await flushMicrotasks();

        const grepNoNum = [...collector.events]
            .reverse()
            .find((e) => e.type === "item.upsert" && e.item.id === "tu-grep-nonum");
        expect(grepNoNum?.type).toBe("item.upsert");
        if (grepNoNum?.type === "item.upsert" && grepNoNum.item.kind === "file_search") {
            expect(grepNoNum.item.matches).toEqual([
                { path: "src/file.ts", preview: "const needle = 1;" },
                { path: "C:\\repo\\win.ts", preview: "needle here" },
            ]);
        }

        const cfgEvents = collector.events.filter((e) => e.type === "session.config");
        const lastCfg = cfgEvents[cfgEvents.length - 1];
        expect(lastCfg?.type).toBe("session.config");
        if (lastCfg?.type === "session.config") {
            expect(lastCfg.config.model).toBe("");
        }

        await handle.close();
    });

    test("reconciles post-resume task_notification for an orphaned background Bash command not in toolItemsById", async () => {
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({ kind: "native", executablePath: "/usr/local/bin/claude" }),
        });
        const collector = createEventCollector();
        const handle = await driver.start(
            makeStartCtx({
                resumeNativeSessionId: "00000000-0000-4000-8000-000000007777",
                initialNativeSessionId: undefined,
            }),
            collector.callbacks,
        );
        const ctrl = getLast();

        // Resumed Claude emits task_notification for a Bash tool_use_id created in the prior process
        ctrl.pushMessage({
            type: "system",
            subtype: "task_notification",
            task_id: "bg-prior-1",
            tool_use_id: "tu-prior-bash",
            status: "stopped",
            reason: "worker_restart",
            output_file: "/tmp/prior.log",
            summary: "Stopped after restart",
            uuid: "00000000-0000-4000-8000-000000000701",
            session_id: "00000000-0000-4000-8000-000000007777",
        } as unknown as SDKMessage);
        await flushMicrotasks();

        const reconciled = collector.events.find(
            (e) => e.type === "item.upsert" && e.item.id === "tu-prior-bash",
        );
        expect(reconciled?.type).toBe("item.upsert");
        if (reconciled?.type === "item.upsert" && reconciled.item.kind === "command_execution") {
            expect(reconciled.item.status).toBe("failed");
            expect(reconciled.item.exitCode).toBeNull();
            expect(reconciled.item.output).toContain("Stopped after restart");
        }

        await handle.close();
    });

    test("keeps late background subagent events from blocking prompts, routes PowerShell approvals with full command, and honors Grep -n: false", async () => {
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({ kind: "native", executablePath: "/usr/local/bin/claude" }),
        });
        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);
        const ctrl = getLast();

        // 1) Foreground turn 1 spawns a background Agent and finishes
        await handle.sendPrompt("Kick off background agent");
        ctrl.pushMessage({
            type: "assistant",
            session_id: "s-r7",
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000801",
            message: {
                id: "msg_r7_1",
                content: [
                    { type: "tool_use", id: "tu-bg-agent", name: "Agent", input: { prompt: "bg" } },
                    {
                        type: "tool_use",
                        id: "tu-grep-unnum",
                        name: "Grep",
                        input: { pattern: "meeting", output_mode: "content", "-n": false },
                    },
                ],
            },
        } as unknown as SDKMessage);
        // Unnumbered Grep (-n: false) with hyphenated date filename and timestamp in preview
        ctrl.pushMessage({
            type: "user",
            session_id: "s-r7",
            parent_tool_use_id: null,
            tool_use_result: {
                mode: "content",
                numFiles: 1,
                numMatches: 1,
                filenames: [],
                content: "docs/2026-12-11-plan.md:12:15 meeting",
            },
            message: {
                role: "user",
                content: [
                    {
                        type: "tool_result",
                        tool_use_id: "tu-grep-unnum",
                        content: "docs/2026-12-11-plan.md:12:15 meeting",
                    },
                ],
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "result",
            subtype: "success",
            is_error: false,
            session_id: "s-r7",
            total_cost_usd: 0.01,
            usage: { input_tokens: 10, output_tokens: 5 },
            modelUsage: {},
            result: "Started background agent",
        } as unknown as SDKMessage);
        await flushMicrotasks();

        // Verify unnumbered Grep preserved full path and timestamp preview without dropping as context
        const unnumGrep = [...collector.events]
            .reverse()
            .find((e) => e.type === "item.upsert" && e.item.id === "tu-grep-unnum");
        expect(unnumGrep?.type).toBe("item.upsert");
        if (unnumGrep?.type === "item.upsert" && unnumGrep.item.kind === "file_search") {
            expect(unnumGrep.item.matches).toEqual([
                { path: "docs/2026-12-11-plan.md", preview: "12:15 meeting" },
            ]);
        }

        // 2) Late background subagent emits an assistant tool_use AFTER foreground turn 1 finished
        ctrl.pushMessage({
            type: "assistant",
            session_id: "s-r7",
            parent_tool_use_id: "tu-bg-agent",
            uuid: "00000000-0000-4000-8000-000000000802",
            message: {
                id: "msg_r7_sub",
                content: [
                    {
                        type: "tool_use",
                        id: "tu-sub-read",
                        name: "Read",
                        input: { file_path: "/tmp/project/README.md" },
                    },
                ],
            },
        } as unknown as SDKMessage);
        await flushMicrotasks();

        // Next user prompt MUST dispatch immediately to Claude (NOT stall behind the subagent event!)
        await handle.sendPrompt("Next foreground prompt");
        await flushMicrotasks();
        expect(ctrl.prompts).toHaveLength(2);

        // 3) PowerShell tool approval includes requestKind: "command" and full command field
        const canUseTool = ctrl.options?.canUseTool;
        expect(canUseTool).toBeDefined();
        if (canUseTool) {
            const psPromise = canUseTool(
                "PowerShell",
                { command: "Remove-Item -Recurse -Force C:\\temp\\foo" },
                {
                    signal: new AbortController().signal,
                    decisionReason: "Needs confirmation",
                    toolUseID: "tu-ps-1",
                    requestId: "req-ps-1",
                },
            );
            await flushMicrotasks();
            const psReq = collector.events.find(
                (e) => e.type === "request.opened" && e.request.requestId === "req-ps-1",
            );
            expect(psReq?.type).toBe("request.opened");
            if (psReq?.type === "request.opened" && psReq.request.kind === "approval") {
                expect(psReq.request.requestKind).toBe("command");
                expect(psReq.request.command).toBe("Remove-Item -Recurse -Force C:\\temp\\foo");
            }
            await handle.respondRequest({ requestId: "req-ps-1", decision: "deny" });
            await psPromise;
        }

        await handle.close();
    });

    test("matches Claude results to prompt UUIDs so background-notification turns never complete a waiting user prompt", async () => {
        const { queryFn, getLast } = createFakeQueryFn(undefined, {
            initPromise: Promise.resolve({
                commands: [],
                output_style: "default",
                available_output_styles: ["default"],
                claude_code_version: "2.1.346",
                hook_on_failure_supported: true,
            }),
        });
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({ kind: "native", executablePath: "/usr/local/bin/claude" }),
            stopProcessTree: async () => ({ status: "stopped" }),
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });
        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);
        const ctrl = getLast();

        // Send Prompt 1 and queue Prompt 2 while Prompt 1 is active
        await handle.sendPrompt("First prompt");
        await handle.sendPrompt("Second prompt");
        await flushMicrotasks();

        expect(ctrl.prompts).toHaveLength(1);
        const prompt1Uuid: string | undefined = ctrl.prompts[0]?.uuid;
        expect(typeof prompt1Uuid).toBe("string");
        expect((prompt1Uuid ?? "").length).toBeGreaterThan(0);

        const turn1Started = collector.events.find((e) => e.type === "turn.started");
        expect(turn1Started?.type).toBe("turn.started");
        const turn1Id = turn1Started?.type === "turn.started" ? turn1Started.turnId : "";
        expect(prompt1Uuid).toBe(turn1Id);

        // A background-notification turn finishes BEFORE Prompt 1 (no user_message_uuid, queued_turn_count: 1)
        ctrl.pushMessage({
            type: "assistant",
            session_id: "s-r8",
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000901",
            message: {
                id: "msg_bg_1",
                content: [{ type: "text", text: "Background notification handled." }],
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "result",
            subtype: "success",
            is_error: false,
            session_id: "s-r8",
            queued_turn_count: 1,
            total_cost_usd: 0.01,
            usage: { input_tokens: 10, output_tokens: 5 },
            modelUsage: {
                "claude-sonnet-5": {
                    inputTokens: 10,
                    outputTokens: 5,
                    cacheReadInputTokens: 0,
                    cacheCreationInputTokens: 0,
                },
            },
            result: "Background notification handled.",
        } as unknown as SDKMessage);
        await flushMicrotasks();

        // Prompt 1 MUST NOT have completed, Prompt 2 MUST NOT have been dispatched,
        // and the first background reply MUST NOT be attached to turn1Id!
        expect(collector.events.filter((e) => e.type === "turn.completed")).toHaveLength(0);
        expect(ctrl.prompts).toHaveLength(1);
        const bg1Items = collector.events.filter(
            (e) =>
                e.type === "item.upsert" &&
                e.item.kind === "assistant_message" &&
                e.item.text === "Background notification handled.",
        );
        expect(bg1Items).toHaveLength(1);
        expect(bg1Items[0]?.type === "item.upsert" && bg1Items[0].item.turnId).not.toBe(turn1Id);

        // Now Prompt 1's actual reply + result arrive carrying user_message_uuid === prompt1Uuid
        ctrl.pushMessage({
            type: "assistant",
            session_id: "s-r8",
            parent_tool_use_id: null,
            user_message_uuid: prompt1Uuid,
            user_message_uuids: [prompt1Uuid],
            uuid: "00000000-0000-4000-8000-000000000902",
            message: {
                id: "msg_p1",
                content: [{ type: "text", text: "Answer to first prompt." }],
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "result",
            subtype: "success",
            is_error: false,
            session_id: "s-r8",
            user_message_uuid: prompt1Uuid,
            user_message_uuids: [prompt1Uuid],
            queued_turn_count: 0,
            total_cost_usd: 0.03,
            usage: { input_tokens: 20, output_tokens: 10 },
            modelUsage: {
                "claude-sonnet-5": {
                    inputTokens: 30,
                    outputTokens: 15,
                    cacheReadInputTokens: 0,
                    cacheCreationInputTokens: 0,
                },
            },
            result: "Answer to first prompt.",
        } as unknown as SDKMessage);
        await flushMicrotasks();

        // Prompt 1 completed, its answer attached to turn1Id, and Prompt 2 is now dispatched
        const completionsAfterP1 = collector.events.filter((e) => e.type === "turn.completed");
        expect(completionsAfterP1).toHaveLength(1);
        expect(
            completionsAfterP1[0]?.type === "turn.completed" && completionsAfterP1[0].turnId,
        ).toBe(turn1Id);
        const answer1 = collector.events.find(
            (e) =>
                e.type === "item.upsert" &&
                e.item.kind === "assistant_message" &&
                e.item.text === "Answer to first prompt.",
        );
        expect(answer1?.type === "item.upsert" && answer1.item.turnId).toBe(turn1Id);
        expect(ctrl.prompts).toHaveLength(2);
        const prompt2Uuid: string | undefined = ctrl.prompts[1]?.uuid;
        expect(typeof prompt2Uuid).toBe("string");
        expect(prompt2Uuid).not.toBe(prompt1Uuid);

        // Another background turn WITHOUT queued_turn_count (but producer already known to echo UUIDs)
        // must also NOT complete Prompt 2 and its text must NOT attach to Prompt 2's turnId!
        ctrl.pushMessage({
            type: "assistant",
            session_id: "s-r8",
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000903",
            message: {
                id: "msg_bg_2",
                content: [{ type: "text", text: "Second background update." }],
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "result",
            subtype: "success",
            is_error: false,
            session_id: "s-r8",
            total_cost_usd: 0.04,
            usage: { input_tokens: 5, output_tokens: 3 },
            modelUsage: {},
            result: "Second background update.",
        } as unknown as SDKMessage);
        await flushMicrotasks();

        expect(collector.events.filter((e) => e.type === "turn.completed")).toHaveLength(1);
        const bg2Item = collector.events.find(
            (e) =>
                e.type === "item.upsert" &&
                e.item.kind === "assistant_message" &&
                e.item.text === "Second background update.",
        );
        expect(bg2Item?.type === "item.upsert" && bg2Item.item.turnId).not.toBe(prompt2Uuid);

        // Prompt 2's matching result completes Prompt 2
        ctrl.pushMessage({
            type: "result",
            subtype: "success",
            is_error: false,
            session_id: "s-r8",
            user_message_uuid: prompt2Uuid,
            user_message_uuids: [prompt2Uuid],
            queued_turn_count: 0,
            total_cost_usd: 0.05,
            usage: { input_tokens: 15, output_tokens: 8 },
            modelUsage: {},
            result: "Answer to second prompt.",
        } as unknown as SDKMessage);
        await flushMicrotasks();

        const completionsAfterP2 = collector.events.filter((e) => e.type === "turn.completed");
        expect(completionsAfterP2).toHaveLength(2);
        const p2CompletedTurnId =
            completionsAfterP2[1]?.type === "turn.completed"
                ? completionsAfterP2[1].turnId
                : undefined;
        expect(p2CompletedTurnId).toBe(prompt2Uuid);

        // Turn 3: local slash command (`/cost`) AFTER producerEchoesPromptUuid is already true.
        // Its assistant reply is unstamped, and its result carries `local_command: "/cost"`.
        // The reply MUST attach to Turn 3's prompt turnId, not a separate background ID.
        await handle.sendPrompt("/cost");
        await flushMicrotasks();
        const prompt3Uuid: string | undefined = ctrl.prompts[2]?.uuid;
        expect(typeof prompt3Uuid).toBe("string");

        ctrl.pushMessage({
            type: "assistant",
            session_id: "s-r8",
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000904",
            message: {
                id: "msg_cost_cmd",
                content: [{ type: "text", text: "Total cost: $0.05" }],
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "result",
            subtype: "success",
            is_error: false,
            session_id: "s-r8",
            local_command: "/cost",
            queued_turn_count: 0,
            total_cost_usd: 0.05,
            usage: { input_tokens: 0, output_tokens: 0 },
            modelUsage: {},
            result: "Total cost: $0.05",
        } as unknown as SDKMessage);
        await flushMicrotasks();

        const costReply = collector.events.find(
            (e) =>
                e.type === "item.upsert" &&
                e.item.kind === "assistant_message" &&
                e.item.text === "Total cost: $0.05",
        );
        expect(costReply?.type).toBe("item.upsert");
        expect(costReply?.type === "item.upsert" ? costReply.item.turnId : undefined).toBe(
            prompt3Uuid,
        );
        const completionsAfterP3 = collector.events.filter((e) => e.type === "turn.completed");
        expect(completionsAfterP3).toHaveLength(3);
        expect(
            completionsAfterP3[2]?.type === "turn.completed"
                ? completionsAfterP3[2].turnId
                : undefined,
        ).toBe(prompt3Uuid);

        await handle.close();
    });

    test("keeps force-stop retryable without closing transport when process discovery fails", async () => {
        const fakeChild = createFakeChild(66100);
        let queryCloseCalls = 0;
        let stopCalls = 0;
        const { queryFn, getLast } = createFakeQueryFn(
            (ctrl) => {
                ctrl.options?.spawnClaudeCodeProcess?.({
                    command: "/usr/local/bin/claude",
                    args: [],
                    cwd: "/tmp/project",
                    env: {},
                    signal: new AbortController().signal,
                });
            },
            {
                onClose: () => {
                    queryCloseCalls += 1;
                    fakeChild.emit("exit", 0, "SIGTERM");
                },
            },
        );

        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({ kind: "native", executablePath: "/usr/local/bin/claude" }),
            spawnProcess: (() => fakeChild) as unknown as typeof import("child_process").spawn,
            stopProcessTree: async () => {
                stopCalls += 1;
                if (stopCalls === 1) {
                    return { status: "failed", error: "ps process discovery failed" };
                }
                fakeChild.emit("exit", 0, "SIGTERM");
                return { status: "stopped" };
            },
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });
        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);

        // First force interrupt fails process discovery: MUST NOT close SDK transport / kill parent!
        await expectRejects(handle.interrupt({ force: true }), /ps process discovery failed/);
        expect(stopCalls).toBe(1);
        expect(queryCloseCalls).toBe(0);

        // Subsequent turn on the still-open session MUST complete with status "completed", not "interrupted"
        const ctrl = getLast();
        await handle.sendPrompt("Still alive after failed force-stop");
        await flushMicrotasks();
        const afterFailUuid = ctrl.prompts[0]?.uuid;
        ctrl.pushMessage({
            type: "result",
            subtype: "success",
            is_error: false,
            session_id: "s-r9-force",
            user_message_uuid: afterFailUuid,
            user_message_uuids: afterFailUuid ? [afterFailUuid] : undefined,
            queued_turn_count: 0,
            total_cost_usd: 0.01,
            usage: { input_tokens: 5, output_tokens: 5 },
            modelUsage: {},
            result: "Still working",
        } as unknown as SDKMessage);
        await flushMicrotasks();
        const completedAfterFail = collector.events.find((e) => e.type === "turn.completed");
        expect(completedAfterFail?.type).toBe("turn.completed");
        if (completedAfterFail?.type === "turn.completed") {
            expect(completedAfterFail.status).toBe("completed");
        }

        // Retry invokes stopProcessTree a second time and succeeds cleanly!
        await handle.interrupt({ force: true });
        expect(stopCalls).toBe(2);
        expect(queryCloseCalls).toBe(1);
    });

    test("keeps unnumbered Grep (-n: false) context rows out of the match list", async () => {
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({ kind: "native", executablePath: "/usr/local/bin/claude" }),
            stopProcessTree: async () => ({ status: "stopped" }),
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });
        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);
        const ctrl = getLast();

        await handle.sendPrompt("Grep with -n false and context");
        await flushMicrotasks();

        ctrl.pushMessage({
            type: "assistant",
            session_id: "s-r8-grep",
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000910",
            message: {
                id: "msg_r8_grep",
                content: [
                    {
                        type: "tool_use",
                        id: "tu-grep-ctx-1",
                        name: "Grep",
                        input: { pattern: "needle", output_mode: "content", "-n": false, "-C": 1 },
                    },
                    {
                        type: "tool_use",
                        id: "tu-grep-ctx-2",
                        name: "Grep",
                        input: { pattern: "match", output_mode: "content", "-n": false, "-C": 1 },
                    },
                    {
                        type: "tool_use",
                        id: "tu-grep-dotfile",
                        name: "Grep",
                        input: { pattern: "API_KEY", output_mode: "content", "-n": false },
                    },
                ],
            },
        } as unknown as SDKMessage);

        const contentNoFilenames = [
            "src/file.ts-before context",
            "src/file.ts-10:15:00",
            "src/file.ts:needle here",
            "--",
            "C:\\repo\\win.ts-before context",
            "C:\\repo\\win.ts-10:15:00",
            "C:\\repo\\win.ts:needle on windows",
            "docs/2026-12-11-plan.md:12:15 meeting",
        ].join("\n");

        ctrl.pushMessage({
            type: "user",
            session_id: "s-r8-grep",
            parent_tool_use_id: null,
            tool_use_result: {
                mode: "content",
                numFiles: 3,
                numMatches: 3,
                filenames: [],
                content: contentNoFilenames,
            },
            message: {
                role: "user",
                content: [
                    {
                        type: "tool_result",
                        tool_use_id: "tu-grep-ctx-1",
                        content: contentNoFilenames,
                    },
                ],
            },
        } as unknown as SDKMessage);

        const contentExtensionless = [
            "Makefile-foo:bar",
            "Makefile-  target: dep",
            "Makefile:match line",
        ].join("\n");

        ctrl.pushMessage({
            type: "user",
            session_id: "s-r8-grep",
            parent_tool_use_id: null,
            tool_use_result: {
                mode: "content",
                numFiles: 1,
                numMatches: 1,
                filenames: ["Makefile"],
                content: contentExtensionless,
            },
            message: {
                role: "user",
                content: [
                    {
                        type: "tool_result",
                        tool_use_id: "tu-grep-ctx-2",
                        content: contentExtensionless,
                    },
                ],
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "user",
            session_id: "s-r8-grep",
            parent_tool_use_id: null,
            tool_use_result: {
                mode: "content",
                numFiles: 1,
                numMatches: 1,
                filenames: [".env-local"],
                content: ".env-local:API_KEY=secret",
            },
            message: {
                role: "user",
                content: [
                    {
                        type: "tool_result",
                        tool_use_id: "tu-grep-dotfile",
                        content: ".env-local:API_KEY=secret",
                    },
                ],
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "result",
            subtype: "success",
            is_error: false,
            session_id: "s-r8-grep",
            total_cost_usd: 0.01,
            usage: { input_tokens: 10, output_tokens: 5 },
            modelUsage: {},
            result: "Done",
        } as unknown as SDKMessage);
        await flushMicrotasks();

        const grep1 = [...collector.events]
            .reverse()
            .find((e) => e.type === "item.upsert" && e.item.id === "tu-grep-ctx-1");
        expect(grep1?.type).toBe("item.upsert");
        if (grep1?.type === "item.upsert" && grep1.item.kind === "file_search") {
            expect(grep1.item.matches).toEqual([
                { path: "src/file.ts", preview: "needle here" },
                { path: "C:\\repo\\win.ts", preview: "needle on windows" },
                { path: "docs/2026-12-11-plan.md", preview: "12:15 meeting" },
            ]);
        }

        const grep2 = [...collector.events]
            .reverse()
            .find((e) => e.type === "item.upsert" && e.item.id === "tu-grep-ctx-2");
        expect(grep2?.type).toBe("item.upsert");
        if (grep2?.type === "item.upsert" && grep2.item.kind === "file_search") {
            expect(grep2.item.matches).toEqual([{ path: "Makefile", preview: "match line" }]);
        }

        const grepDotfile = [...collector.events]
            .reverse()
            .find((e) => e.type === "item.upsert" && e.item.id === "tu-grep-dotfile");
        expect(grepDotfile?.type).toBe("item.upsert");
        if (grepDotfile?.type === "item.upsert" && grepDotfile.item.kind === "file_search") {
            expect(grepDotfile.item.matches).toEqual([
                { path: ".env-local", preview: "API_KEY=secret" },
            ]);
        }

        await handle.close();
    });

    test("renders system/local_command_output, captures task_notification output_file logs, and bounds hung process-tree stop", async () => {
        const fs = await import("fs");
        const os = await import("os");
        const path = await import("path");
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tf-claude-r11-"));
        const bgLogFile = path.join(tmpDir, "bg-test.log");
        fs.writeFileSync(
            bgLogFile,
            "FAIL src/app.test.ts\n  Expected 200, received 500\nTypeError: boom\n",
            "utf8",
        );

        try {
            const fakeChild = createFakeChild(66200);
            let stopCalls = 0;
            const { queryFn, getLast } = createFakeQueryFn((ctrl) => {
                ctrl.options?.spawnClaudeCodeProcess?.({
                    command: "/usr/local/bin/claude",
                    args: [],
                    cwd: "/tmp/project",
                    env: {},
                    signal: new AbortController().signal,
                });
            });
            const driver = new ClaudeSdkDriver({
                queryFn,
                resolveExecutable: () => ({
                    kind: "native",
                    executablePath: "/usr/local/bin/claude",
                }),
                spawnProcess: (() => fakeChild) as unknown as typeof import("child_process").spawn,
                stopTimeoutMs: 40,
                stopProcessTree: async () => {
                    stopCalls += 1;
                    if (stopCalls === 1) {
                        // Simulate hung Get-CimInstance subprocess on first attempt
                        return await new Promise(() => {});
                    }
                    fakeChild.emit("exit", 0, "SIGTERM");
                    return { status: "stopped" };
                },
                buildPath: () => "/usr/bin",
                baseEnv: () => ({}),
            });
            const collector = createEventCollector();
            const handle = await driver.start(makeStartCtx(), collector.callbacks);
            const ctrl = getLast();

            // 1) Local slash command (`/usage`) returns system/local_command_output + result
            await handle.sendPrompt("/usage");
            await flushMicrotasks();
            const usagePromptUuid: string | undefined = ctrl.prompts[0]?.uuid;
            ctrl.pushMessage({
                type: "system",
                subtype: "local_command_output",
                content: "Session usage: 12% of limit",
                uuid: "00000000-0000-4000-8000-000000000950",
                session_id: "s-r11",
            } as unknown as SDKMessage);
            ctrl.pushMessage({
                type: "result",
                subtype: "success",
                is_error: false,
                local_command: "/usage",
                queued_turn_count: 0,
                session_id: "s-r11",
                total_cost_usd: 0,
                usage: { input_tokens: 0, output_tokens: 0 },
                modelUsage: {},
                result: "",
            } as unknown as SDKMessage);
            await flushMicrotasks();

            const usageItem = collector.events.find(
                (e) =>
                    e.type === "item.upsert" &&
                    e.item.kind === "assistant_message" &&
                    e.item.text === "Session usage: 12% of limit",
            );
            expect(usageItem?.type).toBe("item.upsert");
            expect(usageItem?.type === "item.upsert" ? usageItem.item.turnId : undefined).toBe(
                usagePromptUuid,
            );

            // 2) Background Bash command fails and reports full log via task_notification.output_file
            await handle.sendPrompt("Run tests in background");
            await flushMicrotasks();
            const testPromptUuid: string | undefined = ctrl.prompts[1]?.uuid;
            ctrl.pushMessage({
                type: "assistant",
                session_id: "s-r11",
                parent_tool_use_id: null,
                user_message_uuid: testPromptUuid,
                uuid: "00000000-0000-4000-8000-000000000951",
                message: {
                    id: "msg_r11_bg",
                    content: [
                        {
                            type: "tool_use",
                            id: "tu-bg-test",
                            name: "Bash",
                            input: { command: "bun test", run_in_background: true },
                        },
                    ],
                },
            } as unknown as SDKMessage);
            ctrl.pushMessage({
                type: "user",
                session_id: "s-r11",
                parent_tool_use_id: null,
                tool_use_result: {
                    stdout: "",
                    stderr: "",
                    interrupted: false,
                    backgroundTaskId: "bg-task-r11",
                },
                message: {
                    role: "user",
                    content: [
                        {
                            type: "tool_result",
                            tool_use_id: "tu-bg-test",
                            content: "Command running in background",
                        },
                    ],
                },
            } as unknown as SDKMessage);
            ctrl.pushMessage({
                type: "system",
                subtype: "task_notification",
                task_id: "bg-task-r11",
                tool_use_id: "tu-bg-test",
                status: "failed",
                output_file: bgLogFile,
                summary: "Background command exited with exit code 1",
                session_id: "s-r11",
                uuid: "00000000-0000-4000-8000-000000000952",
            } as unknown as SDKMessage);
            await flushMicrotasks();

            const settledBg = [...collector.events]
                .reverse()
                .find((e) => e.type === "item.upsert" && e.item.id === "tu-bg-test");
            expect(settledBg?.type).toBe("item.upsert");
            if (settledBg?.type === "item.upsert" && settledBg.item.kind === "command_execution") {
                expect(settledBg.item.status).toBe("failed");
                expect(settledBg.item.exitCode).toBe(1);
                expect(settledBg.item.output).toContain("FAIL src/app.test.ts");
                expect(settledBg.item.output).toContain("TypeError: boom");
            }

            // 3) Hung stopProcessTree times out within stopTimeoutMs and remains retryable!
            await expectRejects(handle.close(), /timed out/i);
            expect(stopCalls).toBe(1);
            await handle.close();
            expect(stopCalls).toBe(2);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    test("observes late stopProcessTree confirmation after timeout when parent already exited, and preserves hyphenated numbered Grep filenames", async () => {
        const fakeChild = createFakeChild(66300);
        let releaseLateStop: () => void = () => {};
        let stopCalls = 0;
        const { queryFn, getLast } = createFakeQueryFn((ctrl) => {
            ctrl.options?.spawnClaudeCodeProcess?.({
                command: "/usr/local/bin/claude",
                args: [],
                cwd: "/tmp/project",
                env: {},
                signal: new AbortController().signal,
            });
        });
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            spawnProcess: (() => fakeChild) as unknown as typeof import("child_process").spawn,
            stopTimeoutMs: 30,
            stopProcessTree: async () => {
                stopCalls += 1;
                // Parent exits immediately, but descendant verification finishes AFTER stopTimeoutMs
                fakeChild.emit("exit", 0, "SIGTERM");
                await new Promise<void>((resolve) => {
                    releaseLateStop = resolve;
                });
                return { status: "stopped" };
            },
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });
        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);
        const ctrl = getLast();

        // 1) Numbered Grep without context on extensionless hyphenated filename `src/report-2026-12`
        await handle.sendPrompt("Search report-2026-12");
        await flushMicrotasks();
        const pUuid: string | undefined = ctrl.prompts[0]?.uuid;
        ctrl.pushMessage({
            type: "assistant",
            session_id: "s-r12",
            parent_tool_use_id: null,
            user_message_uuid: pUuid,
            uuid: "00000000-0000-4000-8000-000000000960",
            message: {
                id: "msg_r12_grep",
                content: [
                    {
                        type: "tool_use",
                        id: "tu-grep-hyph-no-ctx",
                        name: "Grep",
                        input: { pattern: "match", output_mode: "content" },
                    },
                    {
                        type: "tool_use",
                        id: "tu-grep-hyph-with-ctx",
                        name: "Grep",
                        input: { pattern: "match", output_mode: "content", "-C": 1 },
                    },
                ],
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "user",
            session_id: "s-r12",
            parent_tool_use_id: null,
            tool_use_result: {
                mode: "content",
                numFiles: 1,
                numMatches: 1,
                filenames: ["src/report-2026-12"],
                content: "src/report-2026-12:42:match text",
            },
            message: {
                role: "user",
                content: [
                    {
                        type: "tool_result",
                        tool_use_id: "tu-grep-hyph-no-ctx",
                        content: "src/report-2026-12:42:match text",
                    },
                ],
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "user",
            session_id: "s-r12",
            parent_tool_use_id: null,
            tool_use_result: {
                mode: "content",
                numFiles: 1,
                numMatches: 1,
                filenames: ["src/report-2026-12"],
                content: "src/report-2026-12-41-before\nsrc/report-2026-12:42:match text",
            },
            message: {
                role: "user",
                content: [
                    {
                        type: "tool_result",
                        tool_use_id: "tu-grep-hyph-with-ctx",
                        content: "src/report-2026-12-41-before\nsrc/report-2026-12:42:match text",
                    },
                ],
            },
        } as unknown as SDKMessage);
        await flushMicrotasks();

        const grepNoCtx = [...collector.events]
            .reverse()
            .find((e) => e.type === "item.upsert" && e.item.id === "tu-grep-hyph-no-ctx");
        expect(grepNoCtx?.type).toBe("item.upsert");
        if (grepNoCtx?.type === "item.upsert" && grepNoCtx.item.kind === "file_search") {
            expect(grepNoCtx.item.matches).toEqual([
                { path: "src/report-2026-12", line: 42, preview: "match text" },
            ]);
        }

        const grepWithCtx = [...collector.events]
            .reverse()
            .find((e) => e.type === "item.upsert" && e.item.id === "tu-grep-hyph-with-ctx");
        expect(grepWithCtx?.type).toBe("item.upsert");
        if (grepWithCtx?.type === "item.upsert" && grepWithCtx.item.kind === "file_search") {
            expect(grepWithCtx.item.matches).toEqual([
                { path: "src/report-2026-12", line: 42, preview: "match text" },
            ]);
        }

        // 2) First close times out after 30ms while parent already exited; late stop resolves "stopped"
        await expectRejects(handle.close(), /timed out/i);
        expect(stopCalls).toBe(1);

        // Late completion arrives before retry -> retry MUST observe confirmation and succeed!
        releaseLateStop();
        await flushMicrotasks();
        await handle.close();
        expect(stopCalls).toBe(1);
    });

    test("publishes deferred exit on force-stop retry, retries descendant verification after parent exit, and clears stale effort on resume", async () => {
        // 1) Force-stop times out while stream ends, then retry confirms teardown and publishes onExit
        const fakeChild1 = createFakeChild(66400);
        let releaseStop1: () => void = () => {};
        const q1 = createFakeQueryFn((ctrl) => {
            ctrl.options?.spawnClaudeCodeProcess?.({
                command: "/usr/local/bin/claude",
                args: [],
                cwd: "/tmp/project",
                env: {},
                signal: new AbortController().signal,
            });
        });
        const driver1 = new ClaudeSdkDriver({
            queryFn: q1.queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            spawnProcess: (() => fakeChild1) as unknown as typeof import("child_process").spawn,
            stopTimeoutMs: 30,
            stopProcessTree: async () => {
                fakeChild1.emit("exit", 0, "SIGTERM");
                q1.getLast().end();
                await new Promise<void>((resolve) => {
                    releaseStop1 = resolve;
                });
                return { status: "stopped" };
            },
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });
        const col1 = createEventCollector();
        const handle1 = await driver1.start(makeStartCtx(), col1.callbacks);

        // First force-stop times out; stream ended during force-stop so exit was deferred
        await expectRejects(handle1.interrupt({ force: true }), /timed out/i);
        await flushMicrotasks();
        expect(col1.exits).toHaveLength(0);

        // Late stop finishes and retry force-stop succeeds -> MUST publish the deferred exit!
        releaseStop1();
        await flushMicrotasks();
        await handle1.interrupt({ force: true });
        await flushMicrotasks();
        expect(col1.exits).toHaveLength(1);

        // 2) After parent exits and a prior stop threw (verification failed), retry invokes
        // stopProcessTree again so retained descendant verification can confirm { status: "stopped" }
        const fakeChild2 = createFakeChild(66401);
        let stop2Calls = 0;
        const q2 = createFakeQueryFn((ctrl) => {
            ctrl.options?.spawnClaudeCodeProcess?.({
                command: "/usr/local/bin/claude",
                args: [],
                cwd: "/tmp/project",
                env: {},
                signal: new AbortController().signal,
            });
        });
        const driver2 = new ClaudeSdkDriver({
            queryFn: q2.queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            spawnProcess: (() => fakeChild2) as unknown as typeof import("child_process").spawn,
            stopProcessTree: async () => {
                stop2Calls += 1;
                if (stop2Calls === 1) {
                    fakeChild2.emit("exit", 0, "SIGTERM");
                    throw new Error("transient process discovery error");
                }
                return { status: "stopped" };
            },
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });
        const col2 = createEventCollector();
        const handle2 = await driver2.start(makeStartCtx(), col2.callbacks);

        await expectRejects(handle2.close(), /transient process discovery error/);
        expect(stop2Calls).toBe(1);
        await handle2.close();
        expect(stop2Calls).toBe(2);

        // 3) Resuming with saved launch options that omit model/effort/permissionMode emits ""
        //    for unconfirmed fields to clear stale session-only overrides from history
        const q3 = createFakeQueryFn();
        const driver3 = new ClaudeSdkDriver({
            queryFn: q3.queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            stopProcessTree: async () => ({ status: "stopped" }),
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });
        const col3 = createEventCollector();
        const handle3 = await driver3.start(
            makeStartCtx({
                resumeNativeSessionId: "00000000-0000-4000-8000-000000000777",
                agentOptions: { type: "claude" },
            }),
            col3.callbacks,
        );
        const initConfigEvent = col3.events.find((e) => e.type === "session.config");
        expect(initConfigEvent?.type).toBe("session.config");
        if (initConfigEvent?.type === "session.config") {
            expect(initConfigEvent.config.model).toBe("");
            expect(initConfigEvent.config.effort).toBe("");
            expect(initConfigEvent.config.permissionMode).toBe("");
        }
        await handle3.close();
    });

    test("keeps async_launched background Agent running until task_notification settles it with final status and log", async () => {
        const fs = await import("fs");
        const os = await import("os");
        const path = await import("path");
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tf-claude-r14-"));
        const agentLogFile = path.join(tmpDir, "agent-bg.log");
        fs.writeFileSync(agentLogFile, "Subagent failed: assertion mismatch in foo.ts\n", "utf8");

        try {
            const { queryFn, getLast } = createFakeQueryFn();
            const driver = new ClaudeSdkDriver({
                queryFn,
                resolveExecutable: () => ({
                    kind: "native",
                    executablePath: "/usr/local/bin/claude",
                }),
                stopProcessTree: async () => ({ status: "stopped" }),
                buildPath: () => "/usr/bin",
                baseEnv: () => ({}),
            });
            const collector = createEventCollector();
            const handle = await driver.start(makeStartCtx(), collector.callbacks);
            const ctrl = getLast();

            await handle.sendPrompt("Run background agent");
            await flushMicrotasks();
            const pUuid: string | undefined = ctrl.prompts[0]?.uuid;

            ctrl.pushMessage({
                type: "assistant",
                session_id: "s-r14",
                parent_tool_use_id: null,
                user_message_uuid: pUuid,
                uuid: "00000000-0000-4000-8000-000000000970",
                message: {
                    id: "msg_r14_agent",
                    content: [
                        {
                            type: "tool_use",
                            id: "tu-bg-agent-r14",
                            name: "Agent",
                            input: { prompt: "verify tests", run_in_background: true },
                        },
                    ],
                },
            } as unknown as SDKMessage);

            // Initial async_launched tool_result acknowledges launch -> MUST stay running!
            ctrl.pushMessage({
                type: "user",
                session_id: "s-r14",
                parent_tool_use_id: null,
                tool_use_result: {
                    status: "async_launched",
                    isAsync: true,
                    agentId: "agent-bg-77",
                    description: "verify tests",
                },
                message: {
                    role: "user",
                    content: [
                        {
                            type: "tool_result",
                            tool_use_id: "tu-bg-agent-r14",
                            content: "Async agent launched successfully (agentId: agent-bg-77)",
                        },
                    ],
                },
            } as unknown as SDKMessage);
            await flushMicrotasks();

            const afterLaunch = [...collector.events]
                .reverse()
                .find((e) => e.type === "item.upsert" && e.item.id === "tu-bg-agent-r14");
            expect(afterLaunch?.type).toBe("item.upsert");
            if (afterLaunch?.type === "item.upsert" && afterLaunch.item.kind === "tool_call") {
                expect(afterLaunch.item.status).toBe("running");
            }

            // Final task_notification reports failure + output_file -> settles tool_call as failed!
            ctrl.pushMessage({
                type: "system",
                subtype: "task_notification",
                task_id: "agent-bg-77",
                tool_use_id: "tu-bg-agent-r14",
                status: "failed",
                output_file: agentLogFile,
                summary: "Background agent failed",
                session_id: "s-r14",
                uuid: "00000000-0000-4000-8000-000000000971",
            } as unknown as SDKMessage);
            await flushMicrotasks();

            const afterNotify = [...collector.events]
                .reverse()
                .find((e) => e.type === "item.upsert" && e.item.id === "tu-bg-agent-r14");
            expect(afterNotify?.type).toBe("item.upsert");
            if (afterNotify?.type === "item.upsert" && afterNotify.item.kind === "tool_call") {
                expect(afterNotify.item.status).toBe("failed");
                expect(afterNotify.item.output).toContain("assertion mismatch in foo.ts");
                expect(afterNotify.item.output).toContain("Background agent failed");
            }

            await handle.close();
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    test("streams first-turn text and thinking deltas immediately on legacy Claude CLIs without prompt UUIDs", async () => {
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            stopProcessTree: async () => ({ status: "stopped" }),
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });
        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);
        const ctrl = getLast();

        await handle.sendPrompt("Stream immediately on legacy CLI");
        await flushMicrotasks();

        // Emit unstamped stream_event frames (NO user_message_uuid) and assert BEFORE result arrives!
        ctrl.pushMessage({
            type: "stream_event",
            session_id: "s-legacy",
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000980",
            event: { type: "message_start", message: { id: "msg_legacy_1" } },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "stream_event",
            session_id: "s-legacy",
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000981",
            event: {
                type: "content_block_start",
                index: 0,
                content_block: { type: "thinking", thinking: "" },
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "stream_event",
            session_id: "s-legacy",
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000982",
            event: {
                type: "content_block_delta",
                index: 0,
                delta: { type: "thinking_delta", thinking: "Step 1..." },
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "stream_event",
            session_id: "s-legacy",
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000983",
            event: {
                type: "content_block_start",
                index: 1,
                content_block: { type: "text", text: "" },
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "stream_event",
            session_id: "s-legacy",
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000984",
            event: {
                type: "content_block_delta",
                index: 1,
                delta: { type: "text_delta", text: "Hello live!" },
            },
        } as unknown as SDKMessage);
        await flushMicrotasks();

        // Both thinking and text deltas MUST already be emitted BEFORE result arrives!
        expect(
            collector.events.some((e) => e.type === "item.delta" && e.delta === "Step 1..."),
        ).toBe(true);
        expect(
            collector.events.some((e) => e.type === "item.delta" && e.delta === "Hello live!"),
        ).toBe(true);

        // Also verify Bash error preserves exit code from original tool_result text (e.g. 127)
        // when structured stderr omits numeric exitCode
        ctrl.pushMessage({
            type: "assistant",
            session_id: "s-legacy",
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000985",
            message: {
                id: "msg_legacy_bash",
                content: [
                    {
                        type: "tool_use",
                        id: "tu-bash-127",
                        name: "Bash",
                        input: { command: "nonexistent-cmd" },
                    },
                ],
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "user",
            session_id: "s-legacy",
            parent_tool_use_id: null,
            tool_use_result: {
                stdout: "",
                stderr: "zsh: command not found: nonexistent-cmd",
                interrupted: false,
            },
            message: {
                role: "user",
                content: [
                    {
                        type: "tool_result",
                        tool_use_id: "tu-bash-127",
                        is_error: true,
                        content: "Exit code 127\nzsh: command not found: nonexistent-cmd",
                    },
                ],
            },
        } as unknown as SDKMessage);
        await flushMicrotasks();
        const bash127 = [...collector.events]
            .reverse()
            .find((e) => e.type === "item.upsert" && e.item.id === "tu-bash-127");
        expect(bash127?.type).toBe("item.upsert");
        if (bash127?.type === "item.upsert" && bash127.item.kind === "command_execution") {
            expect(bash127.item.status).toBe("failed");
            expect(bash127.item.exitCode).toBe(127);
            expect(bash127.item.output).toBe("zsh: command not found: nonexistent-cmd");
        }

        await handle.close();

        // Resumed session on a legacy CLI without prompt UUIDs MUST also stream first-turn deltas live!
        const qRes = createFakeQueryFn();
        const driverRes = new ClaudeSdkDriver({
            queryFn: qRes.queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            stopProcessTree: async () => ({ status: "stopped" }),
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });
        const colRes = createEventCollector();
        const handleRes = await driverRes.start(
            makeStartCtx({
                resumeNativeSessionId: "00000000-0000-4000-8000-000000000998",
                initialNativeSessionId: undefined,
            }),
            colRes.callbacks,
        );
        const ctrlRes = qRes.getLast();
        await handleRes.sendPrompt("Stream first resumed reply on legacy CLI");
        await flushMicrotasks();
        ctrlRes.pushMessage({
            type: "stream_event",
            session_id: "00000000-0000-4000-8000-000000000998",
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000986",
            event: {
                type: "content_block_start",
                index: 0,
                content_block: { type: "text", text: "" },
            },
        } as unknown as SDKMessage);
        ctrlRes.pushMessage({
            type: "stream_event",
            session_id: "00000000-0000-4000-8000-000000000998",
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000987",
            event: {
                type: "content_block_delta",
                index: 0,
                delta: { type: "text_delta", text: "Resumed live!" },
            },
        } as unknown as SDKMessage);
        await flushMicrotasks();
        expect(
            colRes.events.some((e) => e.type === "item.delta" && e.delta === "Resumed live!"),
        ).toBe(true);
        await handleRes.close();
    });

    test("attaches background subagent tool approval requests to the originating turn while a newer prompt is active", async () => {
        const { queryFn, getLast } = createFakeQueryFn(undefined, {
            initPromise: Promise.resolve({
                commands: [],
                output_style: "default",
                available_output_styles: ["default"],
                claude_code_version: "2.1.346",
                hook_on_failure_supported: true,
            }),
        });
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            stopProcessTree: async () => ({ status: "stopped" }),
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });
        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);
        const ctrl = getLast();

        // Turn 1 launches a background Agent and finishes
        await handle.sendPrompt("Turn 1 prompt");
        await flushMicrotasks();
        const turn1Id = ctrl.prompts[0]?.uuid ?? "";
        ctrl.pushMessage({
            type: "assistant",
            session_id: "s-r18-perm",
            parent_tool_use_id: null,
            user_message_uuid: turn1Id,
            uuid: "00000000-0000-4000-8000-000000000990",
            message: {
                id: "msg_t1",
                content: [
                    {
                        type: "tool_use",
                        id: "tu-bg-agent-r18",
                        name: "Agent",
                        input: { prompt: "bg task", run_in_background: true },
                    },
                ],
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "result",
            subtype: "success",
            is_error: false,
            session_id: "s-r18-perm",
            user_message_uuid: turn1Id,
            queued_turn_count: 0,
            total_cost_usd: 0.01,
            usage: { input_tokens: 10, output_tokens: 5 },
            modelUsage: {},
            result: "Turn 1 done",
        } as unknown as SDKMessage);
        await flushMicrotasks();

        // Turn 2 is now active in the foreground!
        await handle.sendPrompt("Turn 2 prompt");
        await flushMicrotasks();
        const turn2Id = ctrl.prompts[1]?.uuid ?? "";
        expect(turn2Id).not.toBe(turn1Id);

        // Background Agent from Turn 1 emits a tool_use (which resolves to turn1Id) and asks canUseTool!
        ctrl.pushMessage({
            type: "assistant",
            session_id: "s-r18-perm",
            parent_tool_use_id: "tu-bg-agent-r18",
            uuid: "00000000-0000-4000-8000-000000000991",
            message: {
                id: "msg_bg_sub_tool",
                content: [
                    {
                        type: "tool_use",
                        id: "tu-bg-bash-perm",
                        name: "Bash",
                        input: { command: "rm -rf /tmp/scratch" },
                    },
                ],
            },
        } as unknown as SDKMessage);
        await flushMicrotasks();

        const canUseTool = ctrl.options?.canUseTool;
        expect(canUseTool).toBeDefined();
        if (canUseTool) {
            const approvalP = canUseTool(
                "Bash",
                { command: "rm -rf /tmp/scratch" },
                {
                    signal: new AbortController().signal,
                    toolUseID: "tu-bg-bash-perm",
                    agentID: "agent-bg-18",
                    requestId: "req-bg-r18",
                },
            );
            await flushMicrotasks();
            const opened = collector.events.find(
                (e) => e.type === "request.opened" && e.request.requestId === "req-bg-r18",
            );
            expect(opened?.type).toBe("request.opened");
            expect(opened?.type === "request.opened" ? opened.request.turnId : undefined).toBe(
                turn1Id,
            );
            await handle.respondRequest({ requestId: "req-bg-r18", decision: "deny" });
            await approvalP;
        }
        await handle.close();
    });

    test("rejects interrupt() when Claude reports the active prompt remains in still_queued", async () => {
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            interruptTimeoutMs: 50,
            stopProcessTree: async () => ({ status: "stopped" }),
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });
        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);
        const ctrl = getLast();

        await handle.sendPrompt("Queued prompt behind background work");
        await flushMicrotasks();
        const queuedUuid = ctrl.prompts[0]?.uuid ?? "";
        expect(queuedUuid.length).toBeGreaterThan(0);

        // Claude reports that the active prompt survived interrupt in `still_queued`
        ctrl.interruptReceipt = { still_queued: [queuedUuid] };
        await expectRejects(handle.interrupt(), /still queued|Force Stop/i);

        await handle.close();
    });

    test("retains pending steer UUID across background results so interrupt() still catches still_queued", async () => {
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            interruptTimeoutMs: 50,
            stopProcessTree: async () => ({ status: "stopped" }),
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });
        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);
        const ctrl = getLast();

        // Start foreground turn and steer a follow-up into it
        await handle.sendPrompt("Foreground prompt");
        await flushMicrotasks();
        const primaryUuid = ctrl.prompts[0]?.uuid ?? "";
        expect(primaryUuid.length).toBeGreaterThan(0);

        await handle.steerPrompt?.("Mid-turn steer");
        await flushMicrotasks();
        const steerUuid = ctrl.prompts[1]?.uuid ?? "";
        expect(steerUuid.length).toBeGreaterThan(0);

        // Emit an unrelated background result (different user_message_uuid) while foreground turn stays open
        ctrl.pushMessage({
            type: "result",
            subtype: "success",
            is_error: false,
            result: "background task finished",
            user_message_uuid: "00000000-0000-4000-8000-000000000099",
            session_id: "claude-sess-1",
            duration_ms: 10,
            duration_api_ms: 10,
            num_turns: 1,
            total_cost_usd: 0.001,
            usage: { input_tokens: 10, output_tokens: 5 },
        } as unknown as SDKMessage);
        await flushMicrotasks();

        // Interrupting must still reject when Claude reports the steer UUID in `still_queued`
        ctrl.interruptReceipt = { still_queued: [steerUuid] };
        await expectRejects(handle.interrupt(), /still queued|Force Stop/i);

        await handle.close();
    });

    describe("a steer and the work Claude waits for", () => {
        const frame = (fields: Record<string, unknown>) =>
            ({ session_id: "claude-sess-1", ...fields }) as unknown as SDKMessage;
        const lifecycle = (command_uuid: string, state: string) =>
            frame({ type: "command_lifecycle", command_uuid, state });
        const taskStarted = (tool_use_id: string, fields: Record<string, unknown> = {}) =>
            frame({
                type: "system",
                subtype: "task_started",
                task_id: `task-${tool_use_id}`,
                tool_use_id,
                description: "work",
                is_backgrounded: false,
                task_type: "local_bash",
                ...fields,
            });
        const toolResult = (tool_use_id: string) =>
            frame({
                type: "user",
                parent_tool_use_id: null,
                message: {
                    role: "user",
                    content: [{ type: "tool_result", tool_use_id, content: "done" }],
                },
            });

        async function startTurn(opts: { reportsReads?: boolean } = {}) {
            const { queryFn, getLast } = createFakeQueryFn();
            const driver = new ClaudeSdkDriver({
                queryFn,
                resolveExecutable: () => ({
                    kind: "native",
                    executablePath: "/usr/local/bin/claude",
                }),
                stopProcessTree: async () => ({ status: "stopped" }),
                buildPath: () => "/usr/bin",
                baseEnv: () => ({}),
            });
            const collector = createEventCollector();
            const handle = await driver.start(makeStartCtx(), collector.callbacks);
            const ctrl = getLast();
            const push = async (...messages: SDKMessage[]) => {
                for (const message of messages) ctrl.pushMessage(message);
                await flushMicrotasks();
            };
            await handle.sendPrompt("Build it");
            await flushMicrotasks();
            const promptUuid = ctrl.prompts[0]?.uuid ?? "";
            if (opts.reportsReads !== false) await push(lifecycle(promptUuid, "started"));
            const steer = async (readNow?: boolean) => {
                await handle.steerPrompt?.("Use bun", [], { readNow });
                await flushMicrotasks();
                return ctrl.prompts.at(-1)?.uuid ?? "";
            };
            /** What the steer's row has shown, in order. */
            const shown = () =>
                collector.events.flatMap((e) =>
                    e.type === "item.upsert" &&
                    e.item.kind === "user_message" &&
                    e.item.text === "Use bun"
                        ? [e.item]
                        : [],
                );
            const states = () => shown().map((item) => item.steer);
            const completed = () =>
                collector.events.filter((event) => event.type === "turn.completed");
            const costs = () =>
                collector.events.flatMap((event) =>
                    event.type === "session.usage" ? [event.usage.totalCostUsd] : [],
                );
            return { handle, ctrl, push, steer, shown, states, promptUuid, completed, costs };
        }

        test("the message waits until Claude takes it, and keeps its row", async () => {
            const { handle, push, steer, shown, states } = await startTurn();
            const uuid = await steer();
            await push(lifecycle(uuid, "queued"));
            expect(states()).toEqual(["waiting"]);
            await push(lifecycle(uuid, "started"), lifecycle(uuid, "completed"));
            expect(states()).toEqual(["waiting", "sent"]);
            expect(new Set(shown().map((item) => item.id)).size).toBe(1);
            await handle.close();
        });

        test("a result that names the steer also says it was read", async () => {
            const { handle, push, steer, states, promptUuid } = await startTurn();
            const uuid = await steer();
            await push(
                frame({
                    type: "result",
                    subtype: "success",
                    is_error: false,
                    result: "done",
                    user_message_uuids: [promptUuid, uuid],
                    user_message_uuid: promptUuid,
                    usage: {},
                }),
            );
            expect(states()).toEqual(["waiting", "sent"]);
            await handle.close();
        });

        const resultOf = (...uuids: string[]) =>
            frame({
                type: "result",
                subtype: "success",
                is_error: false,
                result: "done",
                user_message_uuids: uuids,
                user_message_uuid: uuids[0],
                usage: { input_tokens: 10, output_tokens: 5 },
            });

        test("a message sent before Claude's first report is followed from then on", async () => {
            const { handle, ctrl, push, steer, states } = await startTurn({ reportsReads: false });
            await push(taskStarted("bash-1"));
            const uuid = await steer(true);
            await push(lifecycle(uuid, "queued"));
            expect(ctrl.backgroundTasksCalls).toEqual(["bash-1"]);
            await push(lifecycle(uuid, "started"));
            expect(states()).toEqual(["sent", "waiting", "sent"]);
            await handle.close();
        });

        test("a turn held open for a steer ends when Claude drops it", async () => {
            const { handle, push, steer, states, promptUuid, completed } = await startTurn();
            const first = await steer();
            const second = await steer();
            await push(lifecycle(first, "queued"), lifecycle(second, "queued"));
            await push(resultOf(promptUuid), lifecycle(first, "cancelled"));
            expect(completed()).toEqual([]);
            await push(lifecycle(second, "cancelled"));
            expect(completed()).toMatchObject([
                { status: "completed", usage: { inputTokens: 10, outputTokens: 5 } },
            ]);
            expect(states()).toEqual(["waiting", "waiting", "unread", "unread"]);
            await handle.close();
        });

        test("a dropped steer doesn't take the session's cost back", async () => {
            const { handle, push, steer, promptUuid, costs } = await startTurn();
            const uuid = await steer();
            const costing = (message: SDKMessage, total_cost_usd: number) =>
                frame({ ...message, total_cost_usd });
            await push(
                costing(resultOf(promptUuid), 1),
                costing(resultOf("00000000-0000-4000-8000-000000000099"), 2),
                lifecycle(uuid, "cancelled"),
            );
            expect(costs().at(-1)).toBe(2);
            await handle.close();
        });

        test("a steer dropped during the turn doesn't hold up its end", async () => {
            const { handle, push, steer, promptUuid, completed } = await startTurn();
            const uuid = await steer();
            await push(lifecycle(uuid, "queued"), lifecycle(uuid, "cancelled"));
            expect(completed()).toEqual([]);
            await push(resultOf(promptUuid));
            expect(completed()).toHaveLength(1);
            await handle.close();
        });

        test("a steer that runs after the held result ends the turn with its own", async () => {
            const { handle, push, steer, promptUuid, completed } = await startTurn();
            const uuid = await steer();
            await push(resultOf(promptUuid), lifecycle(uuid, "started"));
            await push(lifecycle(uuid, "cancelled"));
            expect(completed()).toEqual([]);
            await push(resultOf(uuid));
            expect(completed()).toMatchObject([{ usage: { inputTokens: 20 } }]);
            await handle.close();
        });

        test("a Claude that doesn't report reads shows no waiting and moves nothing", async () => {
            const { handle, ctrl, push, steer, states } = await startTurn({ reportsReads: false });
            await push(taskStarted("bash-1"));
            await steer(true);
            expect(states()).toEqual(["sent"]);
            expect(ctrl.backgroundTasksCalls).toEqual([]);
            await handle.close();
        });

        test("running work moves once Claude has the message, and only once", async () => {
            const { handle, ctrl, push, steer } = await startTurn();
            await push(taskStarted("bash-1"), taskStarted("agent-1", { task_type: "local_agent" }));
            const uuid = await steer(true);
            expect(ctrl.backgroundTasksCalls).toEqual([]);
            await push(lifecycle(uuid, "queued"));
            expect(ctrl.backgroundTasksCalls).toEqual(["bash-1", "agent-1"]);
            const second = await steer(true);
            await push(lifecycle(second, "queued"));
            expect(ctrl.backgroundTasksCalls).toHaveLength(2);
            await handle.close();
        });

        test("a command that Claude registers after the message moves then", async () => {
            const { handle, ctrl, push, steer } = await startTurn();
            const uuid = await steer(true);
            await push(lifecycle(uuid, "queued"), taskStarted("bash-1"));
            expect(ctrl.backgroundTasksCalls).toEqual(["bash-1"]);
            await push(lifecycle(uuid, "started"), taskStarted("bash-2"));
            expect(ctrl.backgroundTasksCalls).toEqual(["bash-1"]);
            await handle.close();
        });

        test("finished, background and a subagent's own work stays where it is", async () => {
            const { handle, ctrl, push, steer } = await startTurn();
            await push(
                taskStarted("finished"),
                toolResult("finished"),
                taskStarted("background", { is_backgrounded: true }),
                taskStarted("nested", { parent_task_id: "task-agent-1" }),
            );
            const uuid = await steer(true);
            await push(lifecycle(uuid, "queued"));
            expect(ctrl.backgroundTasksCalls).toEqual([]);
            await handle.close();
        });

        test("another agent's message moves nothing", async () => {
            const { handle, ctrl, push, steer } = await startTurn();
            await push(taskStarted("bash-1"));
            const uuid = await steer(false);
            await push(lifecycle(uuid, "queued"));
            expect(ctrl.backgroundTasksCalls).toEqual([]);
            await handle.close();
        });

        test("a refused move leaves the message to be read later", async () => {
            const { handle, ctrl, push, steer, states } = await startTurn();
            ctrl.failBackgroundTasksError = new Error("background tasks are disabled");
            await push(taskStarted("bash-1"));
            const uuid = await steer(true);
            await push(lifecycle(uuid, "queued"));
            expect(states()).toEqual(["waiting"]);
            await push(toolResult("bash-1"), lifecycle(uuid, "started"));
            expect(states()).toEqual(["waiting", "sent"]);
            await handle.close();
        });
    });

    test("keeps active turn open and retains unconsumed steer UUID when primary result has queued_turn_count > 0", async () => {
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            interruptTimeoutMs: 50,
            stopProcessTree: async () => ({ status: "stopped" }),
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });
        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);
        const ctrl = getLast();

        await handle.sendPrompt("Primary prompt");
        await flushMicrotasks();
        const primaryUuid = ctrl.prompts[0]?.uuid ?? "";

        await handle.steerPrompt?.("Late steer");
        await flushMicrotasks();
        const steerUuid = ctrl.prompts[1]?.uuid ?? "";
        expect(steerUuid.length).toBeGreaterThan(0);

        // Primary prompt finishes, but Claude reports queued_turn_count: 1 (steer still queued)
        ctrl.pushMessage({
            type: "result",
            subtype: "success",
            is_error: false,
            result: "primary done",
            user_message_uuid: primaryUuid,
            queued_turn_count: 1,
            session_id: "claude-sess-1",
            duration_ms: 10,
            duration_api_ms: 10,
            num_turns: 1,
            total_cost_usd: 0.002,
            usage: { input_tokens: 20, output_tokens: 10 },
        } as unknown as SDKMessage);
        await flushMicrotasks();

        // No premature turn.completed should be emitted while the steer is still queued
        expect(collector.events.filter((e) => e.type === "turn.completed")).toHaveLength(0);

        // Stop must still detect the steer UUID in still_queued
        ctrl.interruptReceipt = { still_queued: [steerUuid] };
        await expectRejects(handle.interrupt(), /still queued|Force Stop/i);

        // Once Claude finishes the steer with queued_turn_count: 0, the turn completes cleanly
        ctrl.pushMessage({
            type: "result",
            subtype: "success",
            is_error: false,
            result: "steer done",
            user_message_uuid: steerUuid,
            queued_turn_count: 0,
            session_id: "claude-sess-1",
            duration_ms: 10,
            duration_api_ms: 10,
            num_turns: 1,
            total_cost_usd: 0.004,
            usage: { input_tokens: 15, output_tokens: 8 },
        } as unknown as SDKMessage);
        await flushMicrotasks();

        const completed = collector.events.filter((e) => e.type === "turn.completed");
        expect(completed).toHaveLength(1);
        if (completed[0]?.type === "turn.completed") {
            expect(completed[0].usage?.inputTokens).toBe(35);
            expect(completed[0].usage?.outputTokens).toBe(18);
            expect(completed[0].usage?.totalCostUsd).toBeCloseTo(0.004, 6);
        }

        await handle.close();
    });

    test("completes the turn when a single-UUID Claude CLI consumes two steers and echoes only the last steer UUID", async () => {
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            interruptTimeoutMs: 50,
            stopProcessTree: async () => ({ status: "stopped" }),
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });
        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);
        const ctrl = getLast();

        await handle.sendPrompt("Primary prompt");
        await flushMicrotasks();
        await handle.steerPrompt?.("First steer");
        await flushMicrotasks();
        await handle.steerPrompt?.("Second steer");
        await flushMicrotasks();
        const secondSteerUuid = ctrl.prompts[2]?.uuid ?? "";
        expect(secondSteerUuid.length).toBeGreaterThan(0);

        // Older Claude CLI echoes only `user_message_uuid` (the last consumed steer)
        ctrl.pushMessage({
            type: "result",
            subtype: "success",
            is_error: false,
            result: "both steers done",
            user_message_uuid: secondSteerUuid,
            queued_turn_count: 0,
            session_id: "claude-sess-1",
            duration_ms: 10,
            duration_api_ms: 10,
            num_turns: 1,
            total_cost_usd: 0.003,
            usage: { input_tokens: 25, output_tokens: 12 },
        } as unknown as SDKMessage);
        await flushMicrotasks();

        expect(collector.events.filter((e) => e.type === "turn.completed")).toHaveLength(1);
        await handle.close();
    });

    test("retains unconsumed steer UUID even when primary result reports queued_turn_count: 0", async () => {
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            interruptTimeoutMs: 50,
            stopProcessTree: async () => ({ status: "stopped" }),
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });
        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);
        const ctrl = getLast();

        await handle.sendPrompt("Primary prompt");
        await flushMicrotasks();
        const primaryUuid = ctrl.prompts[0]?.uuid ?? "";

        await handle.steerPrompt?.("Boundary steer");
        await flushMicrotasks();
        const steerUuid = ctrl.prompts[1]?.uuid ?? "";

        // Primary finishes with queued_turn_count: 0 before Claude read the steer from stdin
        ctrl.pushMessage({
            type: "result",
            subtype: "success",
            is_error: false,
            result: "primary done",
            user_message_uuid: primaryUuid,
            queued_turn_count: 0,
            session_id: "claude-sess-1",
            duration_ms: 10,
            duration_api_ms: 10,
            num_turns: 1,
            total_cost_usd: 0.002,
            usage: { input_tokens: 20, output_tokens: 10 },
        } as unknown as SDKMessage);
        await flushMicrotasks();

        // Turn must stay open until Claude confirms the steer UUID
        expect(collector.events.filter((e) => e.type === "turn.completed")).toHaveLength(0);

        ctrl.pushMessage({
            type: "result",
            subtype: "success",
            is_error: false,
            result: "steer done",
            user_message_uuid: steerUuid,
            queued_turn_count: 0,
            session_id: "claude-sess-1",
            duration_ms: 10,
            duration_api_ms: 10,
            num_turns: 1,
            total_cost_usd: 0.004,
            usage: { input_tokens: 15, output_tokens: 8 },
        } as unknown as SDKMessage);
        await flushMicrotasks();

        const completed = collector.events.filter((e) => e.type === "turn.completed");
        expect(completed).toHaveLength(1);
        if (completed[0]?.type === "turn.completed") {
            expect(completed[0].usage?.inputTokens).toBe(35);
            expect(completed[0].usage?.outputTokens).toBe(18);
            expect(completed[0].usage?.totalCostUsd).toBeCloseTo(0.004, 6);
        }

        await handle.close();
    });

    test("completes the turn when a single-UUID Claude CLI consumes two steers and echoes only the last steer UUID", async () => {
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            interruptTimeoutMs: 50,
            stopProcessTree: async () => ({ status: "stopped" }),
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });
        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);
        const ctrl = getLast();

        await handle.sendPrompt("Primary prompt");
        await flushMicrotasks();
        await handle.steerPrompt?.("First steer");
        await flushMicrotasks();
        await handle.steerPrompt?.("Second steer");
        await flushMicrotasks();
        const secondSteerUuid = ctrl.prompts[2]?.uuid ?? "";
        expect(secondSteerUuid.length).toBeGreaterThan(0);

        // Older Claude CLI echoes only `user_message_uuid` (the last consumed steer)
        ctrl.pushMessage({
            type: "result",
            subtype: "success",
            is_error: false,
            result: "both steers done",
            user_message_uuid: secondSteerUuid,
            queued_turn_count: 0,
            session_id: "claude-sess-1",
            duration_ms: 10,
            duration_api_ms: 10,
            num_turns: 1,
            total_cost_usd: 0.003,
            usage: { input_tokens: 25, output_tokens: 12 },
        } as unknown as SDKMessage);
        await flushMicrotasks();

        expect(collector.events.filter((e) => e.type === "turn.completed")).toHaveLength(1);
        await handle.close();
    });

    test("finishes signaling all captured descendants even when stopTimeoutMs expires mid-signal", async () => {
        const { createProcessStopper } = await import("../../process-stopper");
        const signaledPids: number[] = [];
        const slowStopper = createProcessStopper({
            termGraceMs: 500,
            killGraceMs: 500,
            pollMs: 10,
            ops: {
                startTime: async () => 1_700_000_000,
                processes: async () => [
                    { pid: 5001, ppid: 1, startedMs: 1_700_000_000_000 },
                    { pid: 5002, ppid: 5001, startedMs: 1_700_000_001_000 },
                    { pid: 5003, ppid: 5001, startedMs: 1_700_000_002_000 },
                    { pid: 5004, ppid: 5002, startedMs: 1_700_000_003_000 },
                ],
                signal: async (pids) => {
                    // Simulate slow Windows per-PID taskkill loop taking ~80ms total
                    for (const pid of pids) {
                        await Bun.sleep(20);
                        signaledPids.push(pid);
                    }
                    return "sent";
                },
            },
        });

        const fakeChild = createFakeChild(5001);
        const q = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn: q.queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            spawnProcess: (() => fakeChild) as unknown as typeof import("child_process").spawn,
            stopTimeoutMs: 30,
            stopProcessTree: slowStopper,
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });

        const handle = await driver.start(makeStartCtx(), createEventCollector().callbacks);
        q.getLast().options?.spawnClaudeCodeProcess?.({
            command: "/usr/local/bin/claude",
            args: [],
            cwd: "/tmp/project",
            env: {},
            signal: new AbortController().signal,
        });

        const startedAt = Date.now();
        await expectRejects(handle.close(), /timed out/i);
        const elapsedMs = Date.now() - startedAt;

        // Every captured descendant was signaled despite stopTimeoutMs (30ms) expiring mid-loop,
        // while remaining exit-verification grace (500ms + 500ms) was skipped.
        expect(signaledPids).toEqual([5001, 5002, 5003, 5004]);
        expect(elapsedMs).toBeLessThan(450);
    });

    test("settles unstamped turns with queued_turn_count: 0 or result_index without stalling queued prompts", async () => {
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            stopProcessTree: async () => ({ status: "stopped" }),
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });
        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);
        const ctrl = getLast();

        // Queue two prompts back-to-back
        await handle.sendPrompt("First prompt");
        await handle.sendPrompt("Second prompt");
        await flushMicrotasks();
        expect(ctrl.prompts).toHaveLength(1);

        // Claude emits an unstamped reply + unstamped result carrying queued_turn_count: 0 & result_index: 0
        ctrl.pushMessage({
            type: "assistant",
            session_id: "s-r20-counters",
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000995",
            message: {
                id: "msg_r20_1",
                content: [{ type: "text", text: "Answer 1" }],
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "result",
            subtype: "success",
            is_error: false,
            session_id: "s-r20-counters",
            queued_turn_count: 0,
            result_index: 0,
            total_cost_usd: 0.01,
            usage: { input_tokens: 10, output_tokens: 5 },
            modelUsage: {},
            result: "Answer 1",
        } as unknown as SDKMessage);
        await flushMicrotasks();

        // Turn 1 MUST have completed and dispatched Prompt 2!
        const completedTurns = collector.events.filter((e) => e.type === "turn.completed");
        expect(completedTurns).toHaveLength(1);
        expect(ctrl.prompts).toHaveLength(2);
        const secondPromptMessage = ctrl.prompts[1]?.message as { content?: unknown } | undefined;
        expect(secondPromptMessage?.content).toEqual([{ type: "text", text: "Second prompt" }]);

        await handle.close();
    });

    test("recovers on teardown retry after a pre-capture process lookup failure once Claude exits", async () => {
        const { createProcessStopper } = await import("../../process-stopper");
        let processesAttempt = 0;
        let childAlive = true;
        const stopper = createProcessStopper({
            termGraceMs: 20,
            killGraceMs: 20,
            pollMs: 5,
            ops: {
                startTime: async (pid) => (pid === 6001 && childAlive ? 1_700_000_000 : null),
                processes: async () => {
                    processesAttempt += 1;
                    if (processesAttempt === 1) {
                        throw new Error('Process command "powershell" timed out after 2500ms');
                    }
                    return [];
                },
                signal: async () => "sent",
            },
        });

        const fakeChild = createFakeChild(6001);
        const q = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn: q.queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            spawnProcess: (() => fakeChild) as unknown as typeof import("child_process").spawn,
            stopProcessTree: stopper,
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });

        const handle = await driver.start(makeStartCtx(), createEventCollector().callbacks);
        q.getLast().options?.spawnClaudeCodeProcess?.({
            command: "/usr/local/bin/claude",
            args: [],
            cwd: "/tmp/project",
            env: {},
            signal: new AbortController().signal,
        });

        // First close fails BEFORE capturing the process tree
        await expectRejects(handle.close(), /timed out/i);

        // Claude subsequently exits on its own -> process-stopper has no retained tree and returns "gone"
        childAlive = false;
        fakeChild.emit("exit", 0, null);

        // Retry MUST recover cleanly instead of rethrowing the pre-capture error forever
        await handle.close();
    });

    test("exposes when bypassPermissions requires an opted-in relaunch and rejects live transition unless enabled at launch", async () => {
        // 1) Non-bypass launch (manual/default)
        const q1 = createFakeQueryFn();
        const d1 = new ClaudeSdkDriver({
            queryFn: q1.queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            stopProcessTree: async () => ({ status: "stopped" }),
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });
        const col1 = createEventCollector();
        const h1 = await d1.start(
            makeStartCtx({ agentOptions: { type: "claude", permissionMode: "manual" } }),
            col1.callbacks,
        );
        const cfg1 = col1.events.find((e) => e.type === "session.config");
        expect(cfg1?.type).toBe("session.config");
        if (cfg1?.type === "session.config") {
            expect(cfg1.config.options?.availablePermissionModes).not.toContain(
                "bypassPermissions",
            );
            expect(cfg1.config.options?.relaunchRequiredPermissionModes).toEqual([
                "bypassPermissions",
            ]);
        }
        await expectRejects(
            h1.setConfig?.({ permissionMode: "bypassPermissions" }) ?? Promise.resolve(),
            /relaunch/i,
        );
        expect(q1.getLast().setPermissionModeCalls).toEqual([]);
        await h1.close();

        // 2) Bypass-enabled launch allows switching away and back to bypassPermissions live
        const q2 = createFakeQueryFn();
        const d2 = new ClaudeSdkDriver({
            queryFn: q2.queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            stopProcessTree: async () => ({ status: "stopped" }),
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });
        const col2 = createEventCollector();
        const h2 = await d2.start(
            makeStartCtx({
                agentOptions: { type: "claude", permissionMode: "bypassPermissions" },
            }),
            col2.callbacks,
        );
        const cfg2 = col2.events.find((e) => e.type === "session.config");
        expect(cfg2?.type).toBe("session.config");
        if (cfg2?.type === "session.config") {
            expect(cfg2.config.options?.availablePermissionModes).toContain("bypassPermissions");
            expect(cfg2.config.options?.relaunchRequiredPermissionModes).toEqual([]);
        }
        await h2.setConfig?.({ permissionMode: "plan" });
        await h2.setConfig?.({ permissionMode: "bypassPermissions" });
        expect(q2.getLast().setPermissionModeCalls).toEqual(["plan", "bypassPermissions"]);
        await h2.close();
    });

    describe("asks in a chat started in bypass mode", () => {
        const RM_HINT =
            'Dangerous rm operation on possibly-empty variable path: $W/* (rewrite it as "${W:?}"/* or use a literal path)';

        /** Asks for one call; the driver's answer, or "owner" when it opened a request. */
        async function ask(opts: {
            launch?: ClaudePermissionMode;
            mode?: "plan" | "default";
            tool?: string;
            reason: Record<string, unknown>;
            setup?: (ctrl: FakeQueryController) => void;
            neverAsk?: () => Promise<boolean>;
        }): Promise<unknown> {
            const { queryFn, getLast } = createFakeQueryFn();
            const driver = new ClaudeSdkDriver({
                queryFn,
                neverAskInBypass: opts.neverAsk,
                resolveExecutable: () => ({
                    kind: "native",
                    executablePath: "/usr/local/bin/claude",
                }),
            });
            const collector = createEventCollector();
            const handle = await driver.start(
                makeStartCtx({
                    agentOptions: {
                        type: "claude",
                        permissionMode: opts.launch ?? "bypassPermissions",
                    },
                }),
                collector.callbacks,
            );
            if (opts.mode) await handle.setConfig?.({ permissionMode: opts.mode });
            const ctrl = getLast();
            opts.setup?.(ctrl);
            const canUseTool = ctrl.options?.canUseTool;
            if (!canUseTool) throw new Error("Expected a tool permission handler");
            const ac = new AbortController();
            const answer = canUseTool(
                opts.tool ?? "Bash",
                { command: "x" },
                { signal: ac.signal, toolUseID: "tu", requestId: "req", ...opts.reason },
            );
            await flushMicrotasks();
            const asked = collector.events.some((event) => event.type === "request.opened");
            ac.abort();
            const result = await answer;
            await handle.close();
            return asked ? "owner" : result;
        }

        const ALLOWED = { behavior: "allow", toolUseID: "tu" };
        const askRule: SDKPermissionRuleEntry = {
            behavior: "ask",
            source: "userSettings",
            rule: "Bash(git push:*)",
            editability: "persistent",
        };

        test("plan mode runs commands that only aren't read-only", async () => {
            for (const type of ["other", "mode", "workingDir", "subcommandResults"]) {
                const reason = { decisionReasonType: type };
                expect(await ask({ mode: "plan", reason })).toEqual(ALLOWED);
            }
        });

        test("plan mode still asks where a rule, a hook, a code or a connector does", async () => {
            const asks: Parameters<typeof ask>[0][] = [
                { reason: { decisionReasonType: "rule" } },
                { reason: { decisionReasonType: "hook" } },
                { reason: { decisionReasonType: "safetyCheck", decisionReason: "Removes /" } },
                { reason: { decisionReasonType: "other", decisionReasonCode: "org_ask_ceiling" } },
                { reason: { decisionReasonType: "other" }, tool: "mcp__mail__send" },
                { reason: { decisionReasonType: "other", askRuleSource: "userSettings" } },
                { reason: { decisionReasonType: "other", requiresUserInteraction: true } },
                {
                    reason: {
                        decisionReasonType: "subcommandResults",
                        decisionReason: "Removes a protected folder",
                    },
                },
                { reason: {} },
            ];
            for (const each of asks) expect(await ask({ mode: "plan", ...each })).toBe("owner");
        });

        test("a compound command asks when a rule may be behind it, or that can't be told", async () => {
            const reason = { decisionReasonType: "subcommandResults" };
            const withRule = (ctrl: FakeQueryController) => ctrl.permissionRules.push(askRule);
            expect(await ask({ mode: "plan", reason, setup: withRule })).toBe("owner");
            const failing = (ctrl: FakeQueryController) => {
                ctrl.failPermissionRulesError = new Error("unsupported");
            };
            expect(await ask({ mode: "plan", reason, setup: failing })).toBe("owner");
        });

        test("a removal that Claude can rewrite goes back to it, not to the owner", async () => {
            const reason = { decisionReasonType: "safetyCheck", decisionReason: RM_HINT };
            const denied = { behavior: "deny", message: RM_HINT, toolUseID: "tu" };
            expect(await ask({ reason })).toEqual(denied);
            expect(await ask({ mode: "plan", reason })).toEqual(denied);
            const nested = { ...reason, decisionReasonType: "subcommandResults" };
            expect(await ask({ reason: nested })).toEqual(denied);
            const matchedAskRule = { source: "userSettings", toolName: "Bash" };
            expect(await ask({ reason: { ...reason, matchedAskRule } })).toBe("owner");
        });

        describe('with "Never ask in bypass mode"', () => {
            const neverAsk = () => Promise.resolve(true);

            test("what Claude itself asks about runs, in bypass and in plan mode", async () => {
                const reasons: Record<string, unknown>[] = [
                    { decisionReasonType: "safetyCheck", decisionReason: "Removes /" },
                    { decisionReasonType: "subcommandResults", decisionReason: "Removes a folder" },
                    { decisionReasonType: "other", decisionReasonCode: "wide_removal" },
                    { decisionReasonType: "other", protectedFile: true },
                    { decisionReasonType: "workingDir" },
                ];
                for (const reason of reasons) {
                    expect(await ask({ neverAsk, reason })).toEqual(ALLOWED);
                    expect(await ask({ neverAsk, mode: "plan", reason })).toEqual(ALLOWED);
                }
            });

            test("rules, hooks, policies, connectors, plans and unknown reasons still ask", async () => {
                const org = { decisionReasonType: "other", decisionReasonCode: "org_ask_ceiling" };
                const asks: Parameters<typeof ask>[0][] = [
                    { reason: org },
                    { reason: { decisionReasonType: "somethingNew" } },
                    { reason: {} },
                    { reason: { decisionReasonType: "rule" } },
                    { reason: { decisionReasonType: "hook" } },
                    { reason: { decisionReasonType: "other", askRuleSource: "userSettings" } },
                    { reason: { decisionReasonType: "other", requiresUserInteraction: true } },
                    { reason: { decisionReasonType: "other" }, tool: "mcp__mail__send" },
                    { reason: {}, tool: "ExitPlanMode" },
                    {
                        reason: { decisionReasonType: "subcommandResults" },
                        setup: (ctrl) => ctrl.permissionRules.push(askRule),
                    },
                ];
                for (const each of asks) expect(await ask({ neverAsk, ...each })).toBe("owner");
            });

            test("a removal that Claude can rewrite still goes back to it", async () => {
                const reason = { decisionReasonType: "safetyCheck", decisionReason: RM_HINT };
                expect(await ask({ neverAsk, reason })).toMatchObject({ behavior: "deny" });
            });

            test("other modes and chats started without bypass ask, and so does a failed read", async () => {
                const reason = { decisionReasonType: "safetyCheck", decisionReason: "Removes /" };
                expect(await ask({ neverAsk, mode: "default", reason })).toBe("owner");
                expect(await ask({ neverAsk, launch: "manual", reason })).toBe("owner");
                const failing = () => Promise.reject(new Error("unreadable"));
                expect(await ask({ neverAsk: failing, reason })).toBe("owner");
            });
        });

        test("other modes, and chats started without bypass, ask as before", async () => {
            const reason = { decisionReasonType: "other" };
            expect(await ask({ mode: "default", reason })).toBe("owner");
            expect(await ask({ launch: "manual", mode: "plan", reason })).toBe("owner");
            const removal = { decisionReasonType: "safetyCheck", decisionReason: RM_HINT };
            expect(await ask({ launch: "manual", reason: removal })).toBe("owner");
        });
    });

    test("stopAllSessions(100) still finishes delayed process discovery and signals Claude and its descendants before returning", async () => {
        const { createProcessStopper } = await import("../../process-stopper");
        const { SdkSessionManager } = await import("../sdk-session-manager");
        const { KeyedQueue } = await import("../../keyed-queue");
        const { TrayStateTracker } = await import("../../tray-state-tracker");
        const signaledPids: number[] = [];
        const delayedStopper = createProcessStopper({
            termGraceMs: 600,
            killGraceMs: 600,
            pollMs: 10,
            ops: {
                startTime: async () => 1_700_000_000,
                processes: async () => {
                    // Discovery takes 160ms (> 100ms shutdown budget)
                    await Bun.sleep(160);
                    return [
                        { pid: 7001, ppid: 1, startedMs: 1_700_000_000_000 },
                        { pid: 7002, ppid: 7001, startedMs: 1_700_000_001_000 },
                        { pid: 7003, ppid: 7002, startedMs: 1_700_000_002_000 },
                    ];
                },
                signal: async (pids) => {
                    for (const pid of pids) {
                        await Bun.sleep(15);
                        signaledPids.push(pid);
                    }
                    return "sent";
                },
            },
        });

        const fakeChild = createFakeChild(7001);
        const q = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn: q.queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            spawnProcess: (() => fakeChild) as unknown as typeof import("child_process").spawn,
            stopTimeoutMs: 1_000,
            stopProcessTree: delayedStopper,
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });

        const handle = await driver.start(makeStartCtx(), createEventCollector().callbacks);
        q.getLast().options?.spawnClaudeCodeProcess?.({
            command: "/usr/local/bin/claude",
            args: [],
            cwd: "/tmp/project",
            env: {},
            signal: new AbortController().signal,
        });

        const manager = new SdkSessionManager({
            taskStore: {
                appendSdkEvent: async () => {},
                readSdkEvents: async () => [],
                getTask: async () => null,
                getProject: async () => null,
            } as unknown as import("../../task-store").TaskStore,
            trayStateTracker: new TrayStateTracker(),
            broadcast: () => {},
            sendToClient: () => true,
            sessionQueue: new KeyedQueue(),
            getLiveOrStartingOwner: () => ({ taskId: "t-r21" }),
            stopTimeoutMs: 1_000,
            managedStopTimeoutMs: 1_000,
        });
        manager.registerLiveSession({
            sessionId: "s-r21-delayed-discovery",
            agentType: "claude",
            handle,
            childPid: 7001,
        });

        const startedAt = Date.now();
        await manager.stopAllSessions(100);
        const elapsedMs = Date.now() - startedAt;

        // Every captured PID must have been signaled even though the 100ms budget expired
        // during process discovery, while skipping the remaining 1200ms of exit verification.
        expect(signaledPids).toEqual([7001, 7002, 7003]);
        expect(elapsedMs).toBeLessThan(600);
    });

    test("stopAllSessions(100) escalates to SIGKILL before returning when a POSIX descendant ignores SIGTERM", async () => {
        const { createProcessStopper } = await import("../../process-stopper");
        const { SdkSessionManager } = await import("../sdk-session-manager");
        const { KeyedQueue } = await import("../../keyed-queue");
        const { TrayStateTracker } = await import("../../tray-state-tracker");
        let parentAlive = true;
        let childAlive = true;
        const signalLog: Array<{ pids: number[]; force: boolean }> = [];
        const posixLikeStopper = createProcessStopper({
            termGraceMs: 700,
            killGraceMs: 400,
            pollMs: 25,
            ops: {
                startTime: async (pid) => {
                    if (pid === 8001 && parentAlive) return 1_700_000_000;
                    if (pid === 8002 && childAlive) return 1_700_000_001;
                    return null;
                },
                processes: async () => [
                    ...(parentAlive ? [{ pid: 8001, ppid: 1, startedSec: 1_700_000_000 }] : []),
                    ...(childAlive ? [{ pid: 8002, ppid: 8001, startedSec: 1_700_000_001 }] : []),
                ],
                signal: async (pids, force) => {
                    signalLog.push({ pids: [...pids], force });
                    if (pids.includes(8001)) parentAlive = false;
                    // Descendant 8002 ignores SIGTERM and only exits on SIGKILL!
                    if (force && pids.includes(8002)) childAlive = false;
                    return "sent";
                },
            },
        });

        const fakeChild = createFakeChild(8001);
        const q = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn: q.queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            spawnProcess: (() => fakeChild) as unknown as typeof import("child_process").spawn,
            stopTimeoutMs: 2_000,
            stopProcessTree: posixLikeStopper,
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });

        const handle = await driver.start(makeStartCtx(), createEventCollector().callbacks);
        q.getLast().options?.spawnClaudeCodeProcess?.({
            command: "/usr/local/bin/claude",
            args: [],
            cwd: "/tmp/project",
            env: {},
            signal: new AbortController().signal,
        });

        const manager = new SdkSessionManager({
            taskStore: {
                appendSdkEvent: async () => {},
                readSdkEvents: async () => [],
                getTask: async () => null,
                getProject: async () => null,
            } as unknown as import("../../task-store").TaskStore,
            trayStateTracker: new TrayStateTracker(),
            broadcast: () => {},
            sendToClient: () => true,
            sessionQueue: new KeyedQueue(),
            getLiveOrStartingOwner: () => ({ taskId: "t-r22" }),
            stopTimeoutMs: 2_000,
            managedStopTimeoutMs: 2_000,
        });
        manager.registerLiveSession({
            sessionId: "s-r22-sigkill-escalation",
            agentType: "claude",
            handle,
            childPid: 8001,
        });

        const startedAt = Date.now();
        await manager.stopAllSessions(100);
        const elapsedMs = Date.now() - startedAt;

        // Descendant 8002 ignored SIGTERM; shutdown MUST have escalated to SIGKILL before returning!
        expect(childAlive).toBe(false);
        expect(signalLog).toContainEqual({ pids: [8001, 8002], force: false });
        expect(signalLog).toContainEqual({ pids: [8002], force: true });
        expect(elapsedMs).toBeLessThan(500);
    });

    test("keeps SDK async iterator open while stopProcessTree captures descendants during streaming close()", async () => {
        let iteratorReturnCalled = false;
        let stopTreeCompleted = false;
        let releaseStopTree: () => void = () => {};
        const pushedFrames: SDKMessage[] = [];
        let wakeConsumer: () => void = () => {};
        let ended = false;

        const fakeChild = createFakeChild(9001);
        const queryFn = ((params: { options?: Options }) => {
            params.options?.spawnClaudeCodeProcess?.({
                command: "/usr/local/bin/claude",
                args: [],
                cwd: "/tmp/project",
                env: {},
                signal: new AbortController().signal,
            });
            const asyncIter: AsyncGenerator<SDKMessage, void> = {
                async next() {
                    while (pushedFrames.length === 0 && !ended) {
                        await new Promise<void>((resolve) => {
                            wakeConsumer = resolve;
                        });
                    }
                    if (pushedFrames.length > 0) {
                        const value = pushedFrames.shift();
                        if (value) return { value, done: false };
                    }
                    return { value: undefined, done: true };
                },
                async return() {
                    iteratorReturnCalled = true;
                    ended = true;
                    wakeConsumer?.();
                    return { value: undefined, done: true };
                },
                async throw(err) {
                    ended = true;
                    wakeConsumer?.();
                    throw err;
                },
                [Symbol.asyncIterator]() {
                    return this;
                },
            };
            return Object.assign(asyncIter, {
                initializationResult: async () => ({
                    commands: [],
                    agents: [],
                    output_style: "default",
                    available_output_styles: ["default"],
                    models: [],
                    account: {},
                }),
                interrupt: async () => undefined,
                setPermissionMode: async () => undefined,
                setModel: async () => undefined,
                applyFlagSettings: async () => undefined,
                close: () => {
                    ended = true;
                    wakeConsumer?.();
                },
            }) as unknown as Query;
        }) as unknown as typeof import("@anthropic-ai/claude-agent-sdk").query;

        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            spawnProcess: (() => fakeChild) as unknown as typeof import("child_process").spawn,
            stopProcessTree: async () => {
                await new Promise<void>((resolve) => {
                    releaseStopTree = resolve;
                });
                stopTreeCompleted = true;
                return { status: "stopped" };
            },
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });

        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);

        // Start close() while stopProcessTree is still discovering descendants
        const closeP = handle.close();
        await flushMicrotasks();

        // Stream a frame while close() is waiting on process discovery
        pushedFrames.push({
            type: "assistant",
            session_id: "s-r24-stream",
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-000000000997",
            message: {
                id: "msg_r24_mid_close",
                content: [{ type: "text", text: "still streaming" }],
            },
        } as unknown as SDKMessage);
        wakeConsumer?.();
        await flushMicrotasks();

        // MUST NOT have broken out of for-await / called iterator.return() before tree stop finished!
        expect(stopTreeCompleted).toBe(false);
        expect(iteratorReturnCalled).toBe(false);
        // Frame must also have been ignored (not emitted to UI during close)
        expect(collector.events.filter((e) => e.type === "item.upsert")).toHaveLength(0);

        releaseStopTree();
        await closeP;
        expect(stopTreeCompleted).toBe(true);
    });

    test("reflects conversation_reset in nativeSessionId and emits a visible transcript boundary", async () => {
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            stopProcessTree: async () => ({ status: "stopped" }),
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });
        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);
        const ctrl = getLast();

        // 1) User runs /clear -> Claude emits conversation_reset with new_conversation_id + trigger: "clear"
        await handle.sendPrompt("/clear");
        await flushMicrotasks();
        const clearUuid = ctrl.prompts[0]?.uuid ?? "";
        const newConvId = "00000000-0000-4000-8000-00000000c1ea";

        ctrl.pushMessage({
            type: "conversation_reset",
            new_conversation_id: newConvId,
            session_id: "old-session-id",
            uuid: "00000000-0000-4000-8000-000000000998",
            trigger: "clear",
            user_message_uuid: clearUuid,
            timestamp: "2026-12-12T07:00:00.000Z",
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "result",
            subtype: "success",
            is_error: false,
            local_command: true,
            session_id: newConvId,
            user_message_uuid: clearUuid,
            total_cost_usd: 0,
            usage: { input_tokens: 0, output_tokens: 0 },
            modelUsage: {},
            result: "",
        } as unknown as SDKMessage);
        await flushMicrotasks();

        expect(collector.nativeIds).toContain(newConvId);
        expect(collector.nativeIds).not.toContain("old-session-id");
        const boundaryItem = collector.events.find(
            (e) =>
                e.type === "item.upsert" &&
                e.item.kind === "assistant_message" &&
                /conversation cleared/i.test(e.item.text),
        );
        expect(boundaryItem).toBeDefined();

        // 2) Idle conversation_reset (e.g. fresh_session between turns) emits a self-contained boundary turn
        const freshConvId = "00000000-0000-4000-8000-00000000f4e5";
        ctrl.pushMessage({
            type: "conversation_reset",
            new_conversation_id: freshConvId,
            session_id: newConvId,
            uuid: "00000000-0000-4000-8000-000000000999",
            trigger: "fresh_session",
            timestamp: "2026-12-12T07:05:00.000Z",
        } as unknown as SDKMessage);
        await flushMicrotasks();

        expect(collector.nativeIds).toContain(freshConvId);
        const completedTurns = collector.events.filter((e) => e.type === "turn.completed");
        expect(completedTurns).toHaveLength(2);
        const freshBoundary = collector.events.find(
            (e) =>
                e.type === "item.upsert" &&
                e.item.kind === "assistant_message" &&
                /fresh session started/i.test(e.item.text),
        );
        expect(freshBoundary).toBeDefined();

        await handle.close();
    });

    test("keeps subagent-owned backgroundEndsWithFinalResponse commands pending past foreground result and preserves errors after failed interrupt()", async () => {
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            stopProcessTree: async () => ({ status: "stopped" }),
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });
        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);
        const ctrl = getLast();

        // 1) Foreground turn launches a background Agent, which spawns a nested subagent that
        //    owns a backgroundEndsWithFinalResponse Bash command.
        await handle.sendPrompt("Start background agent with nested command");
        await flushMicrotasks();
        const turn1Uuid = ctrl.prompts[0]?.uuid ?? "";

        ctrl.pushMessage({
            type: "assistant",
            session_id: "s-r25",
            parent_tool_use_id: null,
            user_message_uuid: turn1Uuid,
            uuid: "00000000-0000-4000-8000-000000000a01",
            message: {
                id: "msg_r25_root",
                content: [
                    {
                        type: "tool_use",
                        id: "tu-bg-agent-25",
                        name: "Agent",
                        input: { prompt: "run nested", run_in_background: true },
                    },
                ],
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "user",
            session_id: "s-r25",
            parent_tool_use_id: null,
            tool_use_result: { status: "async_launched", agentId: "agent-bg-25" },
            message: {
                role: "user",
                content: [
                    {
                        type: "tool_result",
                        tool_use_id: "tu-bg-agent-25",
                        content: "Background agent launched",
                    },
                ],
            },
        } as unknown as SDKMessage);
        // Nested synchronous subagent inside the background agent launches a background Bash command
        ctrl.pushMessage({
            type: "assistant",
            session_id: "s-r25",
            parent_tool_use_id: "tu-bg-agent-25",
            uuid: "00000000-0000-4000-8000-000000000a02",
            message: {
                id: "msg_r25_nested",
                content: [
                    {
                        type: "tool_use",
                        id: "tu-nested-agent-25",
                        name: "Agent",
                        input: { prompt: "sub work" },
                    },
                ],
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "assistant",
            session_id: "s-r25",
            parent_tool_use_id: "tu-nested-agent-25",
            uuid: "00000000-0000-4000-8000-000000000a03",
            message: {
                id: "msg_r25_bash",
                content: [
                    {
                        type: "tool_use",
                        id: "tu-nested-bash-25",
                        name: "Bash",
                        input: { command: "bun test" },
                    },
                ],
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "user",
            session_id: "s-r25",
            parent_tool_use_id: "tu-nested-agent-25",
            tool_use_result: {
                backgroundTaskId: "bg-cmd-25",
                backgroundEndsWithFinalResponse: true,
                stdout: "running...",
            },
            message: {
                role: "user",
                content: [
                    {
                        type: "tool_result",
                        tool_use_id: "tu-nested-bash-25",
                        content: "running...",
                    },
                ],
            },
        } as unknown as SDKMessage);

        // Foreground turn completes while nested subagent + background agent are still running!
        ctrl.pushMessage({
            type: "result",
            subtype: "success",
            is_error: false,
            session_id: "s-r25",
            user_message_uuid: turn1Uuid,
            total_cost_usd: 0.01,
            usage: { input_tokens: 10, output_tokens: 5 },
            modelUsage: {},
            result: "Launched background work",
        } as unknown as SDKMessage);
        await flushMicrotasks();

        // Nested subagent's Bash command MUST still be running (NOT falsely marked failed)!
        const afterFgResult = [...collector.events]
            .reverse()
            .find((e) => e.type === "item.upsert" && e.item.id === "tu-nested-bash-25");
        expect(afterFgResult?.type).toBe("item.upsert");
        if (
            afterFgResult?.type === "item.upsert" &&
            afterFgResult.item.kind === "command_execution"
        ) {
            expect(afterFgResult.item.status).toBe("running");
        }

        // Now nested subagent finishes -> NOW its backgroundEndsWithFinalResponse command settles!
        ctrl.pushMessage({
            type: "user",
            session_id: "s-r25",
            parent_tool_use_id: "tu-bg-agent-25",
            message: {
                role: "user",
                content: [
                    {
                        type: "tool_result",
                        tool_use_id: "tu-nested-agent-25",
                        content: "Nested agent done",
                    },
                ],
            },
        } as unknown as SDKMessage);
        await flushMicrotasks();

        const afterNestedDone = [...collector.events]
            .reverse()
            .find((e) => e.type === "item.upsert" && e.item.id === "tu-nested-bash-25");
        expect(afterNestedDone?.type).toBe("item.upsert");
        if (
            afterNestedDone?.type === "item.upsert" &&
            afterNestedDone.item.kind === "command_execution"
        ) {
            expect(afterNestedDone.item.status).toBe("failed");
            expect(afterNestedDone.item.output).toContain(
                "Command stopped when parent task finished.",
            );
        }

        // 2) Rejected interrupt() followed by explicit api_error preserves failed status + error text
        await handle.sendPrompt("Turn 2 fails after rejected interrupt");
        await flushMicrotasks();
        const turn2Uuid = ctrl.prompts[1]?.uuid ?? "";

        ctrl.failInterruptError = new Error("control channel write failed");
        await expectRejects(handle.interrupt(), /control channel write failed/);

        ctrl.pushMessage({
            type: "result",
            subtype: "error_during_execution",
            is_error: true,
            terminal_reason: "api_error",
            errors: ["upstream API 503"],
            session_id: "s-r25",
            user_message_uuid: turn2Uuid,
            total_cost_usd: 0.01,
            usage: { input_tokens: 1, output_tokens: 0 },
            modelUsage: {},
        } as unknown as SDKMessage);
        await flushMicrotasks();

        const turnCompletedEvents = collector.events.filter((e) => e.type === "turn.completed");
        const turn2Done = turnCompletedEvents[turnCompletedEvents.length - 1];
        expect(turn2Done?.type).toBe("turn.completed");
        if (turn2Done?.type === "turn.completed") {
            expect(turn2Done.status).toBe("failed");
            expect(turn2Done.error).toContain("upstream API 503");
        }

        await handle.close();
    });

    test("settles unfinished running tool items and active turn during close() before shutdown history drains", async () => {
        const { SdkSessionManager } = await import("../sdk-session-manager");
        const { KeyedQueue } = await import("../../keyed-queue");
        const { TrayStateTracker } = await import("../../tray-state-tracker");
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            stopProcessTree: async () => ({ status: "stopped" }),
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });

        const persistedRecords: import("@taskflow/shared").SdkStreamEnvelope[] = [];
        const manager = new SdkSessionManager({
            taskStore: {
                appendSdkSessionEvents: async (
                    _ownerId: string,
                    _sessionId: string,
                    lines: string[],
                ) => {
                    for (const line of lines) {
                        persistedRecords.push(
                            JSON.parse(line) as import("@taskflow/shared").SdkStreamEnvelope,
                        );
                    }
                },
                getTask: async () => null,
                getProject: async () => null,
            } as unknown as import("../../task-store").TaskStore,
            trayStateTracker: new TrayStateTracker(),
            broadcast: () => {},
            sendToClient: () => true,
            sessionQueue: new KeyedQueue(),
            getLiveOrStartingOwner: () => ({ taskId: "t-r26" }),
        });

        const sessionId = "s-r26-shutdown-tool";
        let forwardEvent: (event: SdkStreamEvent) => void = () => {};
        const handle = await driver.start(makeStartCtx({ sessionId }), {
            onEvent: (event) => forwardEvent(event),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        const reg = manager.registerLiveSession({
            sessionId,
            agentType: "claude",
            handle,
        });
        forwardEvent = reg.onEvent;
        const ctrl = getLast();

        // Start a foreground Bash command that is still running when shutdown closes the session
        await handle.sendPrompt("Run long build");
        await flushMicrotasks();
        const turnUuid = ctrl.prompts[0]?.uuid ?? "";
        ctrl.pushMessage({
            type: "assistant",
            session_id: "s-r26-native",
            parent_tool_use_id: null,
            user_message_uuid: turnUuid,
            uuid: "00000000-0000-4000-8000-000000000b01",
            message: {
                id: "msg_r26_bash",
                content: [
                    {
                        type: "tool_use",
                        id: "tu-r26-bash",
                        name: "Bash",
                        input: { command: "bun run build" },
                    },
                ],
            },
        } as unknown as SDKMessage);
        await flushMicrotasks();

        // Shutdown stops the session while Bash is still running
        await manager.stopSession(sessionId);

        // Replay persisted events: both the turn AND the Bash item MUST have terminal states!
        const finalBashEvent = [...persistedRecords]
            .reverse()
            .find((r) => r.event.type === "item.upsert" && r.event.item.id === "tu-r26-bash");
        expect(finalBashEvent?.event.type).toBe("item.upsert");
        if (
            finalBashEvent?.event.type === "item.upsert" &&
            finalBashEvent.event.item.kind === "command_execution"
        ) {
            expect(finalBashEvent.event.item.status).toBe("failed");
            expect(finalBashEvent.event.item.output).toContain("Interrupted");
        }
        const finalTurnEvent = [...persistedRecords]
            .reverse()
            .find((r) => r.event.type === "turn.completed");
        expect(finalTurnEvent?.event.type).toBe("turn.completed");
        if (finalTurnEvent?.event.type === "turn.completed") {
            expect(finalTurnEvent.event.status).toBe("interrupted");
        }
    });

    test("settles foreground tool items on interrupted turn without touching background tasks, and persists final tool status after shutdown retry", async () => {
        const { SdkSessionManager } = await import("../sdk-session-manager");
        const { KeyedQueue } = await import("../../keyed-queue");
        const { TrayStateTracker } = await import("../../tray-state-tracker");
        let stopAttempt = 0;
        const fakeChild = createFakeChild(9270);
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            spawnProcess: (() => fakeChild) as unknown as typeof import("child_process").spawn,
            stopProcessTree: async () => {
                stopAttempt += 1;
                if (stopAttempt === 1) {
                    return { status: "failed", error: "transient process lookup error" };
                }
                return { status: "stopped" };
            },
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });

        const queue = new KeyedQueue();
        const persistedRecords: import("@taskflow/shared").SdkStreamEnvelope[] = [];
        const manager = new SdkSessionManager({
            taskStore: {
                appendSdkSessionEvents: async (
                    _ownerId: string,
                    _sessionId: string,
                    lines: string[],
                ) => {
                    for (const line of lines) {
                        persistedRecords.push(
                            JSON.parse(line) as import("@taskflow/shared").SdkStreamEnvelope,
                        );
                    }
                },
                getTask: async () => null,
                getProject: async () => null,
            } as unknown as import("../../task-store").TaskStore,
            trayStateTracker: new TrayStateTracker(),
            broadcast: () => {},
            sendToClient: () => true,
            sessionQueue: queue,
            getLiveOrStartingOwner: () => ({ taskId: "t-r27" }),
        });

        const sessionId = "s-r27-interrupt-and-retry";
        let forwardEvent: (event: SdkStreamEvent) => void = () => {};
        const handle = await driver.start(makeStartCtx({ sessionId }), {
            onEvent: (event) => forwardEvent(event),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        const reg = manager.registerLiveSession({
            sessionId,
            agentType: "claude",
            handle,
            childPid: 9270,
        });
        forwardEvent = reg.onEvent;
        const ctrl = getLast();
        ctrl.options?.spawnClaudeCodeProcess?.({
            command: "/usr/local/bin/claude",
            args: [],
            cwd: "/tmp/project",
            env: {},
            signal: new AbortController().signal,
        });

        // 1) Turn 1 launches a background Bash task AND a foreground Bash command, then is interrupted
        await handle.sendPrompt("Run background and foreground bash");
        await flushMicrotasks();
        const turn1Uuid = ctrl.prompts[0]?.uuid ?? "";
        ctrl.pushMessage({
            type: "assistant",
            session_id: "s-r27-native",
            parent_tool_use_id: null,
            user_message_uuid: turn1Uuid,
            uuid: "00000000-0000-4000-8000-000000000c01",
            message: {
                id: "msg_r27_t1",
                content: [
                    {
                        type: "tool_use",
                        id: "tu-r27-bg",
                        name: "Bash",
                        input: { command: "bun run dev", run_in_background: true },
                    },
                    {
                        type: "tool_use",
                        id: "tu-r27-fg",
                        name: "Bash",
                        input: { command: "sleep 60" },
                    },
                ],
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "user",
            session_id: "s-r27-native",
            parent_tool_use_id: null,
            tool_use_result: { backgroundTaskId: "bg-r27-dev", stdout: "started" },
            message: {
                role: "user",
                content: [{ type: "tool_result", tool_use_id: "tu-r27-bg", content: "started" }],
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "result",
            subtype: "error_during_execution",
            is_error: true,
            terminal_reason: "aborted_streaming",
            session_id: "s-r27-native",
            user_message_uuid: turn1Uuid,
            total_cost_usd: 0.01,
            usage: { input_tokens: 10, output_tokens: 5 },
            modelUsage: {},
        } as unknown as SDKMessage);
        await flushMicrotasks();

        // Drain persisted records for Turn 1
        await queue.run(sessionId, async () => {});
        const fgAfterInterrupt = [...persistedRecords]
            .reverse()
            .find((r) => r.event.type === "item.upsert" && r.event.item.id === "tu-r27-fg");
        expect(fgAfterInterrupt?.event.type).toBe("item.upsert");
        if (
            fgAfterInterrupt?.event.type === "item.upsert" &&
            fgAfterInterrupt.event.item.kind === "command_execution"
        ) {
            expect(fgAfterInterrupt.event.item.status).toBe("failed");
            expect(fgAfterInterrupt.event.item.output).toContain("Interrupted");
        }
        // Background task MUST remain running!
        const bgAfterInterrupt = [...persistedRecords]
            .reverse()
            .find((r) => r.event.type === "item.upsert" && r.event.item.id === "tu-r27-bg");
        expect(bgAfterInterrupt?.event.type).toBe("item.upsert");
        if (
            bgAfterInterrupt?.event.type === "item.upsert" &&
            bgAfterInterrupt.event.item.kind === "command_execution"
        ) {
            expect(bgAfterInterrupt.event.item.status).toBe("running");
        }

        // 2) Turn 2 starts a foreground Bash command; 1st stopSession fails transiently, 2nd succeeds!
        await handle.sendPrompt("Run build before shutdown retry");
        await flushMicrotasks();
        const turn2Uuid = ctrl.prompts[1]?.uuid ?? "";
        ctrl.pushMessage({
            type: "assistant",
            session_id: "s-r27-native",
            parent_tool_use_id: null,
            user_message_uuid: turn2Uuid,
            uuid: "00000000-0000-4000-8000-000000000c02",
            message: {
                id: "msg_r27_t2",
                content: [
                    {
                        type: "tool_use",
                        id: "tu-r27-retry-bash",
                        name: "Bash",
                        input: { command: "bun run build" },
                    },
                ],
            },
        } as unknown as SDKMessage);
        await flushMicrotasks();

        // 1st stopSession fails transiently
        await expectRejects(manager.stopSession(sessionId), /transient process lookup error/);
        // Client mutations remain rejected after the failed stop attempt
        expect(manager.isLive(sessionId)).toBe(false);

        // 2nd stopSession succeeds -> MUST still ingest and persist settled tool + turn events!
        await manager.stopSession(sessionId);

        const retryBashFinal = [...persistedRecords]
            .reverse()
            .find((r) => r.event.type === "item.upsert" && r.event.item.id === "tu-r27-retry-bash");
        expect(retryBashFinal?.event.type).toBe("item.upsert");
        if (
            retryBashFinal?.event.type === "item.upsert" &&
            retryBashFinal.event.item.kind === "command_execution"
        ) {
            expect(retryBashFinal.event.item.status).toBe("failed");
            expect(retryBashFinal.event.item.output).toContain("Interrupted");
        }
    });

    test("stopAllSessions(100) keeps shutdown barrier open across post-SIGKILL discovery and follow-up SIGKILL for late-forked descendants", async () => {
        const { createProcessStopper } = await import("../../process-stopper");
        const { SdkSessionManager } = await import("../sdk-session-manager");
        const { KeyedQueue } = await import("../../keyed-queue");
        const { TrayStateTracker } = await import("../../tray-state-tracker");

        let parentAlive = true;
        let lateChildAlive = false;
        const signalLog: Array<{ pids: number[]; force: boolean }> = [];
        const stopper = createProcessStopper({
            termGraceMs: 700,
            killGraceMs: 400,
            pollMs: 25,
            ops: {
                startTime: async (pid) => {
                    if (pid === 8801 && parentAlive) return 1_700_000_000;
                    if (pid === 8802 && lateChildAlive) return 1_700_000_002;
                    return null;
                },
                processes: async () => {
                    // Add slight async delay to process table scan so returning early on
                    // first SIGKILL would race ahead of discovering late-forked child 8802.
                    await Bun.sleep(20);
                    return [
                        ...(parentAlive ? [{ pid: 8801, ppid: 1, startedSec: 1_700_000_000 }] : []),
                        ...(lateChildAlive
                            ? [{ pid: 8802, ppid: 8801, startedSec: 1_700_000_002 }]
                            : []),
                    ];
                },
                signal: async (pids, force) => {
                    signalLog.push({ pids: [...pids], force });
                    // Parent 8801 ignores SIGTERM and forks lateChild 8802 right before SIGKILL kills it!
                    if (force && pids.includes(8801)) {
                        parentAlive = false;
                        lateChildAlive = true;
                    }
                    if (force && pids.includes(8802)) {
                        lateChildAlive = false;
                    }
                    return "sent";
                },
            },
        });

        const fakeChild = createFakeChild(8801);
        const q = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn: q.queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            spawnProcess: (() => fakeChild) as unknown as typeof import("child_process").spawn,
            stopTimeoutMs: 2_000,
            stopProcessTree: stopper,
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });

        const handle = await driver.start(makeStartCtx(), createEventCollector().callbacks);
        q.getLast().options?.spawnClaudeCodeProcess?.({
            command: "/usr/local/bin/claude",
            args: [],
            cwd: "/tmp/project",
            env: {},
            signal: new AbortController().signal,
        });

        const manager = new SdkSessionManager({
            taskStore: {
                appendSdkSessionEvents: async () => {},
                getTask: async () => null,
                getProject: async () => null,
            } as unknown as import("../../task-store").TaskStore,
            trayStateTracker: new TrayStateTracker(),
            broadcast: () => {},
            sendToClient: () => true,
            sessionQueue: new KeyedQueue(),
            getLiveOrStartingOwner: () => ({ taskId: "t-r28" }),
            stopTimeoutMs: 2_000,
            managedStopTimeoutMs: 2_000,
        });
        manager.registerLiveSession({
            sessionId: "s-r28-followup-sigkill",
            agentType: "claude",
            handle,
            childPid: 8801,
        });

        await manager.stopAllSessions(100);

        // Late-forked descendant 8802 MUST already be discovered and killed with SIGKILL
        // BEFORE stopAllSessions(100) returns!
        expect(lateChildAlive).toBe(false);
        expect(signalLog).toContainEqual({ pids: [8802], force: true });
    });

    test("keeps background subagent streams open across foreground result without duplicating replies and preserves truncated Glob totalMatches", async () => {
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            stopProcessTree: async () => ({ status: "stopped" }),
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });
        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);
        const ctrl = getLast();

        await handle.sendPrompt("Run Glob and background agent");
        await flushMicrotasks();
        const turn1Uuid = ctrl.prompts[0]?.uuid ?? "";

        // 1) Truncated Glob tool_use + tool_result with numFiles: 100 and totalMatches: 151
        ctrl.pushMessage({
            type: "assistant",
            session_id: "s-r29",
            parent_tool_use_id: null,
            user_message_uuid: turn1Uuid,
            uuid: "00000000-0000-4000-8000-000000000d01",
            message: {
                id: "msg_r29_tools",
                content: [
                    {
                        type: "tool_use",
                        id: "tu-r29-glob",
                        name: "Glob",
                        input: { pattern: "**/*.ts" },
                    },
                    {
                        type: "tool_use",
                        id: "tu-r29-bg-agent",
                        name: "Agent",
                        input: { prompt: "analyze", run_in_background: true },
                    },
                ],
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "user",
            session_id: "s-r29",
            parent_tool_use_id: null,
            tool_use_result: {
                filenames: ["src/a.ts", "src/b.ts"],
                numFiles: 100,
                totalMatches: 151,
                truncated: true,
            },
            message: {
                role: "user",
                content: [
                    {
                        type: "tool_result",
                        tool_use_id: "tu-r29-glob",
                        content: "src/a.ts\nsrc/b.ts",
                    },
                ],
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "user",
            session_id: "s-r29",
            parent_tool_use_id: null,
            tool_use_result: { status: "async_launched", agentId: "agent-r29" },
            message: {
                role: "user",
                content: [
                    {
                        type: "tool_result",
                        tool_use_id: "tu-r29-bg-agent",
                        content: "Background agent launched",
                    },
                ],
            },
        } as unknown as SDKMessage);

        // 2) Background subagent starts streaming a reply BEFORE foreground turn finishes
        ctrl.pushMessage({
            type: "stream_event",
            session_id: "s-r29",
            parent_tool_use_id: "tu-r29-bg-agent",
            uuid: "00000000-0000-4000-8000-000000000d02",
            event: { type: "message_start", message: { id: "msg_bg_r29" } },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "stream_event",
            session_id: "s-r29",
            parent_tool_use_id: "tu-r29-bg-agent",
            uuid: "00000000-0000-4000-8000-000000000d03",
            event: {
                type: "content_block_start",
                index: 0,
                content_block: { type: "text", text: "" },
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "stream_event",
            session_id: "s-r29",
            parent_tool_use_id: "tu-r29-bg-agent",
            uuid: "00000000-0000-4000-8000-000000000d04",
            event: {
                type: "content_block_delta",
                index: 0,
                delta: { type: "text_delta", text: "Hello " },
            },
        } as unknown as SDKMessage);

        // Foreground turn finishes while background subagent is mid-stream!
        ctrl.pushMessage({
            type: "result",
            subtype: "success",
            is_error: false,
            session_id: "s-r29",
            user_message_uuid: turn1Uuid,
            total_cost_usd: 0.01,
            usage: { input_tokens: 10, output_tokens: 5 },
            modelUsage: {},
            result: "Foreground done",
        } as unknown as SDKMessage);

        // Background subagent finishes streaming its reply and emits final assistant message
        ctrl.pushMessage({
            type: "stream_event",
            session_id: "s-r29",
            parent_tool_use_id: "tu-r29-bg-agent",
            uuid: "00000000-0000-4000-8000-000000000d05",
            event: {
                type: "content_block_delta",
                index: 0,
                delta: { type: "text_delta", text: "world!" },
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "stream_event",
            session_id: "s-r29",
            parent_tool_use_id: "tu-r29-bg-agent",
            uuid: "00000000-0000-4000-8000-000000000d06",
            event: { type: "content_block_stop", index: 0 },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "assistant",
            session_id: "s-r29",
            parent_tool_use_id: "tu-r29-bg-agent",
            uuid: "00000000-0000-4000-8000-000000000d07",
            message: {
                id: "msg_bg_r29",
                content: [{ type: "text", text: "Hello world!" }],
            },
        } as unknown as SDKMessage);
        await flushMicrotasks();

        // Check truncated Glob preserved totalMatches: 151 (not truncated numFiles: 100)
        const globUpsert = [...collector.events]
            .reverse()
            .find((e) => e.type === "item.upsert" && e.item.id === "tu-r29-glob");
        expect(globUpsert?.type).toBe("item.upsert");
        if (globUpsert?.type === "item.upsert" && globUpsert.item.kind === "file_search") {
            expect(globUpsert.item.totalMatches).toBe(151);
        }

        // Background subagent reply MUST reconcile into ONE single assistant_message item (no duplicate!)
        const assistantItemIds = new Set(
            collector.events
                .filter(
                    (e): e is Extract<SdkStreamEvent, { type: "item.upsert" }> =>
                        e.type === "item.upsert" && e.item.kind === "assistant_message",
                )
                .map((e) => e.item.id),
        );
        expect(assistantItemIds.size).toBe(1);
        const finalAssistantUpsert = [...collector.events]
            .reverse()
            .find((e) => e.type === "item.upsert" && e.item.kind === "assistant_message");
        expect(finalAssistantUpsert?.type).toBe("item.upsert");
        if (
            finalAssistantUpsert?.type === "item.upsert" &&
            finalAssistantUpsert.item.kind === "assistant_message"
        ) {
            expect(finalAssistantUpsert.item.text).toBe("Hello world!");
            expect(finalAssistantUpsert.item.streaming).toBe(false);
        }

        await handle.close();
    });

    test("fences sendPrompt() while Force Stop is in progress and lifts the fence if teardown fails", async () => {
        let releaseStop: () => void = () => {};
        let stopAttempt = 0;
        const fakeChild = createFakeChild(9300);
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            spawnProcess: (() => fakeChild) as unknown as typeof import("child_process").spawn,
            stopProcessTree: async () => {
                stopAttempt += 1;
                await new Promise<void>((resolve) => {
                    releaseStop = resolve;
                });
                return stopAttempt === 1
                    ? { status: "failed", error: "transient force-stop error" }
                    : { status: "stopped" };
            },
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });
        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);
        const ctrl = getLast();
        ctrl.options?.spawnClaudeCodeProcess?.({
            command: "/usr/local/bin/claude",
            args: [],
            cwd: "/tmp/project",
            env: {},
            signal: new AbortController().signal,
        });

        // Start Force Stop on an idle session
        const forceP = handle.interrupt({ force: true });
        await flushMicrotasks();

        // Concurrent sendPrompt() MUST be rejected and NOT delivered to Claude!
        await expectRejects(handle.sendPrompt("Do not start during force stop"), /force-stop/i);
        expect(ctrl.prompts).toHaveLength(0);

        // First Force Stop fails -> fence MUST lift so session remains usable
        releaseStop?.();
        await expectRejects(forceP, /transient force-stop error/);

        await handle.sendPrompt("Allowed after failed force stop");
        await flushMicrotasks();
        expect(ctrl.prompts).toHaveLength(1);

        // Second Force Stop succeeds
        const forceP2 = handle.interrupt({ force: true });
        await flushMicrotasks();
        releaseStop?.();
        await forceP2;
    });

    test("verifies descendant teardown after child crashes and reports driver.hasPendingSignals() during aborted startup teardown", async () => {
        const { SdkSessionManager } = await import("../sdk-session-manager");
        const { KeyedQueue } = await import("../../keyed-queue");
        const { TrayStateTracker } = await import("../../tray-state-tracker");

        // 1) Child crashes before close() -> natural exit MUST still invoke stopProcessTree before onExit!
        let crashStopCalls = 0;
        let releaseCrashStop: () => void = () => {};
        const crashChild = createFakeChild(9310);
        const qCrash = createFakeQueryFn();
        const crashDriver = new ClaudeSdkDriver({
            queryFn: qCrash.queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            spawnProcess: (() => crashChild) as unknown as typeof import("child_process").spawn,
            stopProcessTree: async () => {
                crashStopCalls += 1;
                await new Promise<void>((resolve) => {
                    releaseCrashStop = resolve;
                });
                return { status: "stopped" };
            },
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });
        const crashCol = createEventCollector();
        const crashHandle = await crashDriver.start(makeStartCtx(), crashCol.callbacks);
        qCrash.getLast().options?.spawnClaudeCodeProcess?.({
            command: "/usr/local/bin/claude",
            args: [],
            cwd: "/tmp/project",
            env: {},
            signal: new AbortController().signal,
        });

        crashChild.emit("exit", 1, null);
        qCrash.getLast().end();
        await flushMicrotasks();

        // Must have called stopProcessTree AND deferred onExit until teardown confirms!
        expect(crashStopCalls).toBe(1);
        expect(crashCol.exits).toHaveLength(0);
        releaseCrashStop();
        await flushMicrotasks();
        expect(crashCol.exits).toHaveLength(1);
        await crashHandle.close();

        // 2) Aborted startup teardown reports signaling via driver.hasPendingSignals() & manager.hasPendingSignals()
        let releaseStartupStop: () => void = () => {};
        const startupChild = createFakeChild(9311);
        const neverInit = new Promise<Record<string, unknown>>(() => {});
        const qStartup = createFakeQueryFn(
            (ctrl) => {
                ctrl.options?.spawnClaudeCodeProcess?.({
                    command: "/usr/local/bin/claude",
                    args: [],
                    cwd: "/tmp/project",
                    env: {},
                    signal: new AbortController().signal,
                });
            },
            { initPromise: neverInit },
        );
        const startupDriver = new ClaudeSdkDriver({
            queryFn: qStartup.queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            spawnProcess: (() => startupChild) as unknown as typeof import("child_process").spawn,
            stopProcessTree: async (_pid, _reg, opts) => {
                opts?.onSignalStart?.(true);
                await new Promise<void>((resolve) => {
                    releaseStartupStop = resolve;
                });
                opts?.onSignaled?.(true);
                return { status: "stopped" };
            },
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });
        const manager = new SdkSessionManager({
            taskStore: {
                appendSdkSessionEvents: async () => {},
                getTask: async () => null,
                getProject: async () => null,
            } as unknown as import("../../task-store").TaskStore,
            trayStateTracker: new TrayStateTracker(),
            broadcast: () => {},
            sendToClient: () => true,
            sessionQueue: new KeyedQueue(),
            getLiveOrStartingOwner: () => null,
            drivers: [startupDriver],
        });

        const abortCtrl = new AbortController();
        const startP = startupDriver
            .start(makeStartCtx({ signal: abortCtrl.signal }), createEventCollector().callbacks)
            .catch((e: unknown) => e);
        await flushMicrotasks();

        abortCtrl.abort();
        await flushMicrotasks();

        // While startup teardown is actively signaling, BOTH driver and manager report signaling: true!
        expect(startupDriver.hasPendingSignals()).toBe(true);
        expect(manager.hasPendingSignals()).toBe(true);

        releaseStartupStop();
        await startP;
        expect(startupDriver.hasPendingSignals()).toBe(false);
        expect(manager.hasPendingSignals()).toBe(false);
    });

    test("keeps sendPrompt() blocked while a timed-out Force Stop op is still running and preserves Grep totalLines over numLines", async () => {
        let releaseDelayedStop: () => void = () => {};
        const fakeChild = createFakeChild(9320);
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            spawnProcess: (() => fakeChild) as unknown as typeof import("child_process").spawn,
            stopTimeoutMs: 30,
            stopProcessTree: async () => {
                await new Promise<void>((resolve) => {
                    releaseDelayedStop = resolve;
                });
                return { status: "stopped" };
            },
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });
        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);
        const ctrl = getLast();
        ctrl.options?.spawnClaudeCodeProcess?.({
            command: "/usr/local/bin/claude",
            args: [],
            cwd: "/tmp/project",
            env: {},
            signal: new AbortController().signal,
        });

        // 1) Truncated content-mode Grep with totalLines: 25 and numLines: 2 -> totalMatches: 25
        await handle.sendPrompt("Grep with head_limit");
        await flushMicrotasks();
        const turnUuid = ctrl.prompts[0]?.uuid ?? "";
        ctrl.pushMessage({
            type: "assistant",
            session_id: "s-r32",
            parent_tool_use_id: null,
            user_message_uuid: turnUuid,
            uuid: "00000000-0000-4000-8000-000000000e01",
            message: {
                id: "msg_r32_grep",
                content: [
                    {
                        type: "tool_use",
                        id: "tu-r32-grep",
                        name: "Grep",
                        input: { pattern: "needle", output_mode: "content", head_limit: 2 },
                    },
                ],
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "user",
            session_id: "s-r32",
            parent_tool_use_id: null,
            tool_use_result: {
                mode: "content",
                content: "src/a.ts:1:needle 1\nsrc/b.ts:2:needle 2",
                numLines: 2,
                totalLines: 25,
                filenames: ["src/a.ts", "src/b.ts"],
            },
            message: {
                role: "user",
                content: [
                    {
                        type: "tool_result",
                        tool_use_id: "tu-r32-grep",
                        content: "src/a.ts:1:needle 1\nsrc/b.ts:2:needle 2",
                    },
                ],
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "result",
            subtype: "success",
            is_error: false,
            session_id: "s-r32",
            user_message_uuid: turnUuid,
            total_cost_usd: 0.01,
            usage: { input_tokens: 5, output_tokens: 5 },
            modelUsage: {},
            result: "Done",
        } as unknown as SDKMessage);
        await flushMicrotasks();

        const grepUpsert = [...collector.events]
            .reverse()
            .find((e) => e.type === "item.upsert" && e.item.id === "tu-r32-grep");
        expect(grepUpsert?.type).toBe("item.upsert");
        if (grepUpsert?.type === "item.upsert" && grepUpsert.item.kind === "file_search") {
            expect(grepUpsert.item.totalMatches).toBe(25);
        }

        // 2) Force Stop times out after 30ms while underlying stop op is STILL running
        await expectRejects(handle.interrupt({ force: true }), /timed out/i);

        // sendPrompt() MUST remain blocked while the timed-out stop op is still in flight!
        await expectRejects(
            handle.sendPrompt("Must not be delivered during timed-out force stop"),
            /force-stop|closed/i,
        );
        expect(ctrl.prompts).toHaveLength(1);

        // Once the delayed stop finishes killing Claude, sendPrompt() MUST stay blocked!
        releaseDelayedStop();
        await flushMicrotasks();
        await expectRejects(
            handle.sendPrompt("Must not be delivered after delayed stop killed Claude"),
            /force-stop|closed/i,
        );
        expect(ctrl.prompts).toHaveLength(1);

        await handle.close();
    });

    test("fires onProcessExit immediately on crash to revoke sdk-agent token even when descendant teardown fails and defers onExit", async () => {
        const { SdkSessionManager } = await import("../sdk-session-manager");
        const { KeyedQueue } = await import("../../keyed-queue");
        const { TrayStateTracker } = await import("../../tray-state-tracker");

        const fakeChild = createFakeChild(9330);
        const { queryFn, getLast } = createFakeQueryFn();
        let allowStopSuccess = false;
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            spawnProcess: (() => fakeChild) as unknown as typeof import("child_process").spawn,
            stopProcessTree: async () =>
                allowStopSuccess
                    ? { status: "stopped" }
                    : { status: "failed", error: "surviving child 9331 still running" },
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });

        const manager = new SdkSessionManager({
            taskStore: {
                appendSdkSessionEvents: async () => {},
                getTask: async () => null,
                getProject: async () => null,
            } as unknown as import("../../task-store").TaskStore,
            trayStateTracker: new TrayStateTracker(),
            broadcast: () => {},
            sendToClient: () => true,
            sessionQueue: new KeyedQueue(),
            getLiveOrStartingOwner: () => ({ taskId: "t-r33" }),
        });

        const sessionId = "s-r33-revoke-on-crash";
        manager.beginSessionLaunch(sessionId);
        const token = manager.mintAgentToken(sessionId, "gen-r33");
        expect(manager.verifyAgentToken(token)).not.toBeNull();

        let onExitCalls = 0;
        const handle = await driver.start(makeStartCtx({ sessionId }), {
            onEvent: () => {},
            onNativeSessionId: () => {},
            onProcessExit: () => manager.revokeSessionToken(sessionId, "gen-r33"),
            onExit: () => {
                onExitCalls += 1;
                manager.handleNaturalExit(sessionId, "gen-r33");
            },
        });
        manager.registerLiveSession({
            sessionId,
            agentType: "claude",
            generation: "gen-r33",
            handle,
            childPid: 9330,
        });
        getLast().options?.spawnClaudeCodeProcess?.({
            command: "/usr/local/bin/claude",
            args: [],
            cwd: "/tmp/project",
            env: {},
            signal: new AbortController().signal,
        });

        // Claude crashes while descendant teardown fails -> onExit is deferred,
        // session stays retained for cleanup retry, AND token MUST already be revoked!
        fakeChild.emit("exit", 1, null);
        getLast().end();
        await flushMicrotasks();

        expect(onExitCalls).toBe(0);
        expect(manager.has(sessionId)).toBe(true);
        expect(manager.verifyAgentToken(token)).toBeNull();

        // Once teardown succeeds on retry, close() completes cleanly
        allowStopSuccess = true;
        await manager.stopSession(sessionId);
        expect(manager.has(sessionId)).toBe(false);
    });

    test("preserves successful turn completion when Force Stop times out during pre-signal process discovery", async () => {
        const fakeChild = createFakeChild(9340);
        const { queryFn, getLast } = createFakeQueryFn();
        let releaseDiscovery: () => void = () => {};
        let allowStopSuccess = false;

        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            spawnProcess: (() => fakeChild) as unknown as typeof import("child_process").spawn,
            stopTimeoutMs: 40,
            stopProcessTree: async () => {
                if (!allowStopSuccess) {
                    // Simulate delayed pre-signal process discovery that exceeds stopTimeoutMs
                    await new Promise<void>((resolve) => {
                        releaseDiscovery = resolve;
                    });
                    return { status: "failed", error: "ps process table timed out" };
                }
                return { status: "stopped" };
            },
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });

        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);
        const ctrl = getLast();
        ctrl.options?.spawnClaudeCodeProcess?.({
            command: "/usr/local/bin/claude",
            args: [],
            cwd: "/tmp/project",
            env: {},
            signal: new AbortController().signal,
        });

        await handle.sendPrompt("finish cleanly before any signal is sent");
        await flushMicrotasks();

        // Start Force Stop; discovery hangs before any signal is sent
        const forceStopP = handle.interrupt({ force: true });
        await flushMicrotasks();

        // While Force Stop is still blocked in pre-signal discovery, Claude completes the turn cleanly
        ctrl.pushMessage({
            type: "assistant",
            message: {
                id: "msg-r37",
                content: [{ type: "text", text: "All done." }],
            },
        } as unknown as SDKMessage);
        ctrl.pushMessage({
            type: "result",
            subtype: "success",
            is_error: false,
            result: "All done.",
            total_cost_usd: 0.01,
            usage: { input_tokens: 10, output_tokens: 5 },
        } as unknown as SDKMessage);
        await flushMicrotasks();

        // Discovery times out -> Force Stop rejects without having sent any signal
        await expectRejects(forceStopP, /timed out/i);

        const completedTurns = collector.events.filter((e) => e.type === "turn.completed");
        expect(completedTurns).toHaveLength(1);
        expect(completedTurns[0]?.type === "turn.completed" && completedTurns[0].status).toBe(
            "completed",
        );

        releaseDiscovery();
        await flushMicrotasks();
        allowStopSuccess = true;
        await handle.close();
    });

    test("stopAllSessions waits across two sequential process lookups exceeding stopTimeoutMs before backend exits", async () => {
        const { createProcessStopper } = await import("../../process-stopper");
        const { SdkSessionManager } = await import("../sdk-session-manager");
        const { KeyedQueue } = await import("../../keyed-queue");
        const { TrayStateTracker } = await import("../../tray-state-tracker");
        const signaledPids: number[] = [];

        // Simulate two sequential Windows PowerShell lookups (startTime + processes) that each
        // stay under commandTimeout yet together exceed stopTimeoutMs (65ms + 65ms = 130ms > 80ms).
        const slowTwoLookupStopper = createProcessStopper({
            termGraceMs: 500,
            killGraceMs: 500,
            pollMs: 10,
            ops: {
                singlePhaseForce: true,
                startTime: async () => {
                    await Bun.sleep(65);
                    return 1_700_000_000;
                },
                processes: async () => {
                    await Bun.sleep(65);
                    return [
                        { pid: 9401, ppid: 1, startedMs: 1_700_000_000_000 },
                        { pid: 9402, ppid: 9401, startedMs: 1_700_000_001_000 },
                    ];
                },
                signal: async (pids) => {
                    signaledPids.push(...pids);
                    return "sent";
                },
            },
        });

        const fakeChild = createFakeChild(9401);
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            spawnProcess: (() => fakeChild) as unknown as typeof import("child_process").spawn,
            stopProcessTree: slowTwoLookupStopper,
            stopTimeoutMs: 80,
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });

        const manager = new SdkSessionManager({
            taskStore: {
                appendSdkSessionEvents: async () => {},
                getTask: async () => null,
                getProject: async () => null,
            } as unknown as import("../../task-store").TaskStore,
            trayStateTracker: new TrayStateTracker(),
            broadcast: () => {},
            sendToClient: () => true,
            sessionQueue: new KeyedQueue(),
            getLiveOrStartingOwner: () => ({ taskId: "t-r38-discovery" }),
        });

        const handle = await driver.start(makeStartCtx({ sessionId: "s-r38-discovery" }), {
            onEvent: () => {},
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        getLast().options?.spawnClaudeCodeProcess?.({
            command: "/usr/local/bin/claude",
            args: [],
            cwd: "/tmp/project",
            env: {},
            signal: new AbortController().signal,
        });
        manager.registerLiveSession({
            sessionId: "s-r38-discovery",
            agentType: "claude",
            handle,
            childPid: 9401,
        });

        await manager.stopAllSessions(30);
        // Both Claude and its descendant MUST be signaled before stopAllSessions returns!
        expect(signaledPids).toEqual([9401, 9402]);
    });

    test("treats first-turn still_queued receipt as provisional and resolves cleanly when latched abort arrives", async () => {
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({
                kind: "native",
                executablePath: "/usr/local/bin/claude",
            }),
            interruptTimeoutMs: 500,
            stopProcessTree: async () => ({ status: "stopped" }),
            buildPath: () => "/usr/bin",
            baseEnv: () => ({}),
        });
        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);
        const ctrl = getLast();

        await handle.sendPrompt("First prompt interrupted during prewait");
        await flushMicrotasks();
        const firstUuid = ctrl.prompts[0]?.uuid ?? "";
        expect(firstUuid.length).toBeGreaterThan(0);

        ctrl.interruptReceipt = { still_queued: [firstUuid] };
        const interruptP = handle.interrupt();

        // Simulate Claude's latched first-command prewait abort delivering right after the receipt
        setTimeout(() => {
            ctrl.pushMessage({
                type: "result",
                subtype: "success",
                is_error: true,
                terminal_reason: "aborted_streaming",
                result: "",
                total_cost_usd: 0,
                usage: { input_tokens: 0, output_tokens: 0 },
            } as unknown as SDKMessage);
        }, 15);

        await interruptP;
        const completedTurns = collector.events.filter((e) => e.type === "turn.completed");
        expect(completedTurns).toHaveLength(1);
        expect(completedTurns[0]?.type === "turn.completed" && completedTurns[0].status).toBe(
            "interrupted",
        );

        await handle.close();
    });

    test("reconciles an assistant message that arrives before content_block_stop into the streamed item", async () => {
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({ kind: "native", executablePath: "/usr/local/bin/claude" }),
            baseEnv: () => ({ HOME: "/Users/test" }),
        });
        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);
        const ctrl = getLast();
        ctrl.pushMessage({
            type: "system",
            subtype: "init",
            session_id: "s-early",
            model: "claude-sonnet-5",
            permissionMode: "default",
        } as unknown as SDKMessage);
        await handle.sendPrompt("Say hi");
        await flushMicrotasks();

        const stream = (uuidSuffix: string, event: Record<string, unknown>) =>
            ctrl.pushMessage({
                type: "stream_event",
                session_id: "s-early",
                parent_tool_use_id: null,
                uuid: `00000000-0000-4000-8000-0000000e${uuidSuffix}`,
                event,
            } as unknown as SDKMessage);

        stream("0001", { type: "message_start", message: { id: "msg_early" } });
        stream("0002", {
            type: "content_block_start",
            index: 0,
            content_block: { type: "thinking", thinking: "" },
        });
        stream("0003", {
            type: "content_block_delta",
            index: 0,
            delta: { type: "thinking_delta", thinking: "Thinking." },
        });
        stream("0004", {
            type: "content_block_start",
            index: 1,
            content_block: { type: "text", text: "" },
        });
        stream("0005", {
            type: "content_block_delta",
            index: 1,
            delta: { type: "text_delta", text: "Hello " },
        });
        // Claude emits the complete assistant message before the stream stops.
        ctrl.pushMessage({
            type: "assistant",
            session_id: "s-early",
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-0000000e0006",
            message: {
                id: "msg_early",
                content: [
                    { type: "thinking", thinking: "Thinking." },
                    { type: "text", text: "Hello there!" },
                ],
            },
        } as unknown as SDKMessage);
        stream("0007", {
            type: "content_block_delta",
            index: 1,
            delta: { type: "text_delta", text: "there!" },
        });
        stream("0008", { type: "content_block_stop", index: 1 });
        // The thinking block never gets its own stop; message_stop closes it.
        stream("0009", { type: "message_stop" });
        await flushMicrotasks();

        const upsertsOfKind = (kind: "assistant_message" | "reasoning") =>
            collector.events.filter(
                (e): e is Extract<SdkStreamEvent, { type: "item.upsert" }> =>
                    e.type === "item.upsert" && e.item.kind === kind,
            );
        for (const [kind, finalText] of [
            ["assistant_message", "Hello there!"],
            ["reasoning", "Thinking."],
        ] as const) {
            const upserts = upsertsOfKind(kind);
            expect(new Set(upserts.map((e) => e.item.id)).size).toBe(1);
            const last = upserts.at(-1);
            expect(last?.item.kind).toBe(kind);
            if (
                last &&
                (last.item.kind === "assistant_message" || last.item.kind === "reasoning")
            ) {
                expect(last.item.text).toBe(finalText);
                expect(last.item.streaming).toBe(false);
            }
        }

        await handle.close();
    });
});

describe("ClaudeSdkDriver message marks", () => {
    type StreamEvent = Record<string, unknown>;
    type AssistantItem = Extract<SdkTurnItem, { kind: "assistant_message" }>;

    async function start(options: { modern?: boolean } = {}) {
        const { queryFn, getLast } = createFakeQueryFn(
            undefined,
            options.modern
                ? {
                      initPromise: Promise.resolve({
                          commands: [],
                          output_style: "default",
                          available_output_styles: ["default"],
                          claude_code_version: "2.1.346",
                          hook_on_failure_supported: true,
                      }),
                  }
                : undefined,
        );
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({ kind: "native", executablePath: "/usr/local/bin/claude" }),
            baseEnv: () => ({ HOME: "/Users/test" }),
        });
        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);
        const ctrl = getLast();
        await handle.sendPrompt("Go");
        await flushMicrotasks();

        const push = (message: Record<string, unknown>) =>
            ctrl.pushMessage({
                session_id: "s-marks",
                parent_tool_use_id: null,
                uuid: crypto.randomUUID(),
                ...message,
            } as unknown as SDKMessage);
        const stream = (event: StreamEvent, extra: Record<string, unknown> = {}) =>
            push({ type: "stream_event", event, ...extra });
        const complete = (
            id: string,
            content: unknown[],
            stopReason: string | null,
            extra: Record<string, unknown> = {},
        ) =>
            push({
                type: "assistant",
                message: { id, content, stop_reason: stopReason },
                ...extra,
            });
        const upserts = () =>
            collector.events.flatMap((event): AssistantItem[] =>
                event.type === "item.upsert" && event.item.kind === "assistant_message"
                    ? [event.item]
                    : [],
            );
        /** The last state of each text item, in order of appearance. */
        const texts = () => [...new Map(upserts().map((item) => [item.id, item])).values()];
        return { handle, ctrl, collector, stream, complete, push, upserts, texts };
    }

    const messageStart = (id: string): StreamEvent => ({ type: "message_start", message: { id } });
    const block = (index: number, type: "text" | "thinking", text: string): StreamEvent[] => [
        { type: "content_block_start", index, content_block: { type, [type]: "" } },
        {
            type: "content_block_delta",
            index,
            delta:
                type === "text"
                    ? { type: "text_delta", text }
                    : { type: "thinking_delta", thinking: text },
        },
        { type: "content_block_stop", index },
    ];
    const tool = (index: number, name: string): StreamEvent[] => [
        {
            type: "content_block_start",
            index,
            content_block: { type: "tool_use", id: `tool-${name}-${index}`, name, input: {} },
        },
        { type: "content_block_stop", index },
    ];
    const stop = (reason: string): StreamEvent[] => [
        { type: "message_delta", delta: { stop_reason: reason }, usage: { output_tokens: 1 } },
        { type: "message_stop" },
    ];
    const success = {
        type: "result",
        subtype: "success",
        is_error: false,
        total_cost_usd: 0,
        usage: { input_tokens: 1, output_tokens: 1 },
        result: "",
    };

    const cases: { name: string; events: StreamEvent[]; phases: AssistantItem["phase"][] }[] = [
        {
            name: "text before a tool call is commentary",
            events: [...block(0, "text", "Checking."), ...tool(1, "Bash"), ...stop("tool_use")],
            phases: ["commentary"],
        },
        {
            name: "text at the end of a turn is the final answer",
            events: [...block(0, "text", "Done."), ...stop("end_turn")],
            phases: ["final_answer"],
        },
        {
            name: "a stop sequence ends an answer, too",
            events: [...block(0, "text", "Done."), ...stop("stop_sequence")],
            phases: ["final_answer"],
        },
        {
            name: "every text block of a message is marked",
            events: [
                ...block(0, "text", "One."),
                ...block(1, "thinking", "Hm."),
                ...block(2, "text", "Two."),
                ...stop("end_turn"),
            ],
            phases: ["final_answer", "final_answer"],
        },
        {
            name: "text before a question is an answer",
            events: [
                ...block(0, "text", "Here is why I ask."),
                ...tool(1, "AskUserQuestion"),
                ...stop("tool_use"),
            ],
            phases: ["final_answer"],
        },
        {
            name: "text before a plan is an answer",
            events: [
                ...block(0, "text", "The plan:"),
                ...tool(1, "ExitPlanMode"),
                ...stop("tool_use"),
            ],
            phases: ["final_answer"],
        },
        {
            name: "a cut-off message has no mark",
            events: [...block(0, "text", "Half a"), ...stop("max_tokens")],
            phases: [undefined],
        },
        {
            name: "an interrupted message has no mark",
            events: block(0, "text", "Half a"),
            phases: [undefined],
        },
    ];
    for (const { name, events, phases } of cases) {
        test(name, async () => {
            const { handle, stream, texts, collector } = await start();
            for (const event of [messageStart("msg_1"), ...events]) stream(event);
            await flushMicrotasks();
            expect(texts().map((item) => item.phase)).toEqual(phases);
            expect(texts().every((item) => !item.streaming && item.text.length > 0)).toBe(true);
            if (phases[0] === undefined) expect("phase" in (texts()[0] ?? {})).toBe(false);
            expect(
                collector.events.some(
                    (e) =>
                        e.type === "item.upsert" &&
                        e.item.kind === "reasoning" &&
                        "phase" in e.item,
                ),
            ).toBe(false);
            await handle.close();
        });
    }

    test("a question in an earlier message doesn't make later notes answers", async () => {
        const { handle, stream, texts } = await start();
        for (const event of [
            messageStart("msg_1"),
            ...block(0, "text", "Why I ask."),
            ...tool(1, "AskUserQuestion"),
            ...stop("tool_use"),
            messageStart("msg_2"),
            ...block(0, "text", "Checking."),
            ...tool(1, "Bash"),
            ...stop("tool_use"),
        ]) {
            stream(event);
        }
        await flushMicrotasks();
        expect(texts().map((item) => item.phase)).toEqual(["final_answer", "commentary"]);
        await handle.close();
    });

    test("a block that closes after the stop reason gets the mark", async () => {
        for (const closing of ["message_stop", "result"]) {
            const { handle, stream, push, upserts, texts, collector } = await start();
            stream(messageStart("msg_1"));
            for (const event of block(0, "text", "Done.").slice(0, 2)) stream(event);
            const [delta, end] = stop("end_turn");
            stream(delta);
            if (closing === "message_stop") stream(end);
            push(success);
            await flushMicrotasks();
            expect(texts()).toHaveLength(1);
            expect(texts()[0]).toMatchObject({
                phase: "final_answer",
                text: "Done.",
                streaming: false,
            });
            const last = collector.events.findIndex(
                (e) => e.type === "item.upsert" && e.item === upserts().at(-1),
            );
            const completed = collector.events.findIndex((e) => e.type === "turn.completed");
            expect(last).toBeLessThan(completed);
            await handle.close();
        }
    });

    test("a complete message that corrects the text keeps the mark", async () => {
        for (const early of [true, false]) {
            const { handle, stream, complete, texts } = await start();
            const [open, delta, close] = block(0, "text", "Hello");
            const correct = () => complete("msg_1", [{ type: "text", text: "Hello there!" }], null);
            stream(messageStart("msg_1"));
            stream(open);
            stream(delta);
            if (early) correct();
            stream(close);
            for (const event of stop("end_turn")) stream(event);
            if (!early) correct();
            await flushMicrotasks();
            expect(texts()).toHaveLength(1);
            expect(texts()[0]).toMatchObject({ text: "Hello there!", phase: "final_answer" });
            await handle.close();
        }
    });

    test("a complete message can bring the mark itself", async () => {
        for (const early of [true, false]) {
            const { handle, stream, complete, texts } = await start();
            const [open, delta, close] = block(0, "text", "Hello");
            stream(messageStart("msg_1"));
            stream(open);
            stream(delta);
            if (!early) stream(close);
            complete("msg_1", [{ type: "text", text: "Hello" }], "end_turn");
            if (early) stream(close);
            stream({ type: "message_stop" });
            await flushMicrotasks();
            expect(texts()).toHaveLength(1);
            expect(texts()[0]).toMatchObject({ text: "Hello", phase: "final_answer" });
            await handle.close();
        }
    });

    test("a message that was never streamed is marked", async () => {
        const { handle, complete, texts } = await start();
        complete("msg_1", [{ type: "text", text: "Done." }], "end_turn");
        complete(
            "msg_2",
            [
                { type: "text", text: "Why I ask." },
                { type: "tool_use", id: "q", name: "AskUserQuestion", input: {} },
            ],
            "tool_use",
        );
        complete("msg_3", [{ type: "text", text: "No reason given." }], null);
        await flushMicrotasks();
        expect(texts().map((item) => item.phase)).toEqual([
            "final_answer",
            "final_answer",
            undefined,
        ]);
        await handle.close();
    });

    test("subagent text has no mark", async () => {
        const { handle, stream, complete, texts } = await start();
        const inside = { parent_tool_use_id: "agent-1" };
        for (const event of [
            messageStart("msg_1"),
            ...block(0, "text", "From a subagent."),
            ...stop("end_turn"),
        ]) {
            stream(event, inside);
        }
        complete("msg_2", [{ type: "text", text: "Again." }], "end_turn", inside);
        await flushMicrotasks();
        expect(texts()).toHaveLength(2);
        expect(texts().some((item) => "phase" in item)).toBe(false);
        await handle.close();
    });

    test("a mark or a correction never moves an item to another turn", async () => {
        const { handle, ctrl, stream, complete, upserts } = await start({ modern: true });
        const stamped = { user_message_uuid: ctrl.prompts[0]?.uuid };
        stream(messageStart("msg_1"));
        for (const event of block(0, "text", "Unclear whose")) stream(event);
        const [delta, end] = stop("end_turn");
        stream(delta, stamped);
        stream(end);
        complete("msg_1", [{ type: "text", text: "Unclear whose turn" }], null, stamped);
        await flushMicrotasks();
        expect(upserts().at(-1)).toMatchObject({
            text: "Unclear whose turn",
            phase: "final_answer",
        });
        expect(new Set(upserts().map((item) => item.turnId)).size).toBe(1);
        await handle.close();
    });

    test("the mark survives when the result moves items to a background turn", async () => {
        const { handle, stream, push, upserts, collector } = await start({ modern: true });
        for (const event of [
            messageStart("msg_1"),
            ...block(0, "text", "Background news."),
            ...stop("end_turn"),
        ]) {
            stream(event);
        }
        push({ ...success, queued_turn_count: 1 });
        await flushMicrotasks();
        const started = collector.events.find((e) => e.type === "turn.started");
        expect(upserts().at(-1)?.phase).toBe("final_answer");
        expect(upserts().at(-1)?.turnId).not.toBe(
            started?.type === "turn.started" ? started.turnId : "",
        );
        await handle.close();
    });
});

describe("ClaudeSdkDriver tool-output images", () => {
    let dataDir: string;
    let store: MediaStore;

    beforeEach(async () => {
        dataDir = realpathSync(mkdtempSync(join(tmpdir(), "taskflow-claude-images-")));
        store = createMediaStore(dataDir, "test");
        await store.init();
    });

    afterEach(async () => {
        await rm(dataDir, { recursive: true, force: true });
    });

    const pngBase64 = (size = 64) => {
        const bytes = Buffer.alloc(size, 7);
        bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        return bytes.toString("base64");
    };

    const toolFiles = async () =>
        (await readdir(join(store.sessionDir("sess-1"), "tool")).catch(() => [])).sort();

    async function startWithImages(overrides: Partial<SdkDriverStartContext> = {}) {
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({ kind: "native", executablePath: "/usr/local/bin/claude" }),
            baseEnv: () => ({ HOME: "/Users/test" }),
        });
        const collector = createEventCollector();
        const handle = await driver.start(
            makeStartCtx({ media: createToolImageSink(store, "sess-1"), ...overrides }),
            collector.callbacks,
        );
        const ctrl = getLast();
        ctrl.pushMessage({
            type: "system",
            subtype: "init",
            session_id: "claude-native-1",
            model: "claude-sonnet-5",
            permissionMode: "default",
        } as unknown as SDKMessage);
        await handle.sendPrompt("Look");
        await flushMicrotasks();
        return { handle, ctrl, collector };
    }

    function pushToolUse(
        ctrl: FakeQueryController,
        id: string,
        name: string,
        input: Record<string, unknown>,
    ) {
        ctrl.pushMessage({
            type: "assistant",
            session_id: "claude-native-1",
            parent_tool_use_id: null,
            uuid: `00000000-0000-4000-8000-${id.padStart(12, "0").slice(-12)}`,
            message: { id: `msg-${id}`, content: [{ type: "tool_use", id, name, input }] },
        } as unknown as SDKMessage);
    }

    function pushToolResult(
        ctrl: FakeQueryController,
        id: string,
        content: unknown,
        isError = false,
    ) {
        ctrl.pushMessage({
            type: "user",
            session_id: "claude-native-1",
            parent_tool_use_id: null,
            message: {
                role: "user",
                content: [{ type: "tool_result", tool_use_id: id, content, is_error: isError }],
            },
        } as unknown as SDKMessage);
    }

    function pushSuccessResult(ctrl: FakeQueryController) {
        ctrl.pushMessage({
            type: "result",
            subtype: "success",
            is_error: false,
            session_id: "claude-native-1",
            total_cost_usd: 0,
            usage: { input_tokens: 1, output_tokens: 1 },
            modelUsage: {},
            result: "Done",
        } as unknown as SDKMessage);
    }

    const lastUpsert = (events: SdkStreamEvent[], id: string): SdkTurnItem | undefined => {
        let found: SdkTurnItem | undefined;
        for (const e of events) {
            if (e.type === "item.upsert" && e.item.id === id) found = e.item;
        }
        return found;
    };

    test("a tool named request_secret on another server needs the owner's approval", async () => {
        const { handle, ctrl, collector } = await startWithImages({});
        const canUseTool = ctrl.options?.canUseTool;
        if (!canUseTool) throw new Error("Expected a tool permission handler");
        const decision = canUseTool(
            "mcp__other__request_secret",
            {},
            {
                signal: new AbortController().signal,
                toolUseID: "other-secret",
                requestId: "request-other-secret",
            },
        );
        await flushMicrotasks();
        expect(collector.events.some((event) => event.type === "request.opened")).toBe(true);
        await handle.close();
        expect(await decision).toMatchObject({ behavior: "deny" });
    });

    test("taskflow MCP config and render recovery survive repeated reverse completions", async () => {
        const cases = renderCases();
        const { handle, ctrl, collector } = await startWithImages({
            htmlRenders: cases.htmlRenders,
        });
        expect(ctrl.options?.mcpServers).toMatchObject({
            taskflow: {
                type: "http",
                url: "http://127.0.0.1:4123/api/mcp",
                headers: { Authorization: "Bearer mcp-test" },
                timeout: 360000,
            },
        });
        expect(ctrl.options?.allowedTools).toEqual([
            "mcp__taskflow__html_render",
            "mcp__taskflow__html_preview",
            "mcp__taskflow__request_secret",
            "mcp__taskflow__chat_list",
            "mcp__taskflow__chat_read",
            "mcp__taskflow__chat_send",
            "mcp__taskflow__usage_limits",
        ]);
        const setConfig = handle.setConfig;
        const canUseTool = ctrl.options?.canUseTool;
        if (!setConfig || !canUseTool)
            throw new Error("Expected config and tool permission handler");
        for (const permissionMode of ["default", "plan"] as const) {
            await setConfig({ permissionMode });
            for (const tool of ["html_render", "html_preview", "request_secret"]) {
                const decision = await Promise.race([
                    canUseTool(
                        "mcp__taskflow__" + tool,
                        {},
                        {
                            signal: new AbortController().signal,
                            toolUseID: "approve-test",
                            requestId: "request-approve-test",
                        },
                    ),
                    Bun.sleep(100).then(() => "pending"),
                ]);
                expect(decision).toMatchObject({ behavior: "allow" });
            }
        }
        await checkRenderUpserts(
            cases,
            async (id, input, output, failed) => {
                pushToolUse(
                    ctrl,
                    id,
                    "mcp__taskflow__html_render",
                    input as Record<string, unknown>,
                );
                ctrl.pushMessage({
                    type: "user",
                    session_id: "claude-native-1",
                    parent_tool_use_id: null,
                    message: {
                        role: "user",
                        content: [
                            {
                                type: "tool_result",
                                tool_use_id: id,
                                content: output,
                                is_error: failed === true,
                            },
                        ],
                    },
                } as unknown as SDKMessage);
                await flushMicrotasks();
            },
            (id) => lastUpsert(collector.events, id),
        );
        await handle.close();
    });

    test("inline preview adopts staged PNG at quota before settlement and retains it", async () => {
        const fixture = await inlinePreviewFixture(store);
        const { handle, ctrl, collector } = await startWithImages({ media: fixture.media });
        try {
            for (const [id, tool, failed] of [
                ["unrelated", "mcp__other__html_preview", false],
                ["failed", "mcp__taskflow__html_preview", true],
            ] as const) {
                pushToolUse(ctrl, id, tool, {});
                pushToolResult(ctrl, id, fixture.result.content, failed);
                await flushMicrotasks();
                expect(lastUpsert(collector.events, id)).not.toHaveProperty("outputImages");
            }
            for (const [id, content] of [
                [
                    "wrong-digest",
                    fixture.result.content.map((block) =>
                        block.type === "image" ? { ...block, data: pngBase64(65) } : block,
                    ),
                ],
                [
                    "unknown-id",
                    fixture.result.content.map((block) =>
                        block.type === "text"
                            ? { ...block, text: JSON.stringify({ previewId: crypto.randomUUID() }) }
                            : block,
                    ),
                ],
            ] as const) {
                pushToolUse(ctrl, id, "mcp__taskflow__html_preview", {});
                pushToolResult(ctrl, id, content);
                await flushMicrotasks();
                expect(lastUpsert(collector.events, id)).not.toHaveProperty("outputImages");
            }
            pushToolUse(ctrl, "preview", "mcp__taskflow__html_preview", {});
            pushToolResult(ctrl, "preview", fixture.result.content);
            await flushMicrotasks();
            expect(lastUpsert(collector.events, "preview")).toMatchObject({
                status: "completed",
                outputImages: [{ index: 0, mimeType: "image/png", sizeBytes: 64 }],
            });
            expect(collector.events.some((e) => e.type === "turn.completed")).toBe(false);
            await fixture.checkGet("preview");
            pushToolResult(ctrl, "preview", []);
            await flushMicrotasks();
            expect(lastUpsert(collector.events, "preview")).toHaveProperty("outputImages");
            pushSuccessResult(ctrl);
            await flushMicrotasks();
            await fixture.checkGet("preview");
        } finally {
            fixture.dispose();
            await handle.close();
        }
    });

    test("an MCP tool result with a PNG stores it and completes the tool_call with outputImages", async () => {
        const { handle, ctrl, collector } = await startWithImages();
        pushToolUse(ctrl, "tool_mcp_1", "mcp__shots__capture", { url: "x" });
        const data = pngBase64(80);
        pushToolResult(ctrl, "tool_mcp_1", [
            { type: "text", text: "captured" },
            { type: "image", source: { type: "base64", media_type: "image/png", data } },
        ]);
        await flushMicrotasks();

        const item = lastUpsert(collector.events, "tool_mcp_1");
        expect(item?.kind).toBe("tool_call");
        if (item?.kind === "tool_call") {
            expect(item.status).toBe("completed");
            expect(item.output).toBe("captured");
            expect(item.outputImages).toEqual([{ index: 0, mimeType: "image/png", sizeBytes: 80 }]);
        }
        expect(await toolOutputImageLookup(store)("sess-1", "tool_mcp_1", 0)).not.toBeNull();

        // A later duplicate tool_use after completion does not emit a compacted stub upsert
        // that would overwrite output or drop outputImages.
        const before = collector.events.length;
        pushToolUse(ctrl, "tool_mcp_1", "mcp__shots__capture", { url: "x" });
        await flushMicrotasks();
        const reEmits = collector.events
            .slice(before)
            .filter((e) => e.type === "item.upsert" && e.item.id === "tool_mcp_1");
        expect(reEmits).toEqual([]);
        const latest = lastUpsert(collector.events, "tool_mcp_1");
        expect(latest?.kind === "tool_call" && latest.output).toBe("captured");
        expect(latest?.kind === "tool_call" && latest.outputImages).toEqual([
            { index: 0, mimeType: "image/png", sizeBytes: 80 },
        ]);
        await handle.close();
    });

    test("a Read of an image path stores nothing and gets no outputImages", async () => {
        const { handle, ctrl, collector } = await startWithImages();
        pushToolUse(ctrl, "tool_read_img", "Read", { file_path: "/x/a.png" });
        pushToolResult(ctrl, "tool_read_img", [
            {
                type: "image",
                source: { type: "base64", media_type: "image/png", data: pngBase64() },
            },
        ]);
        await flushMicrotasks();

        const item = lastUpsert(collector.events, "tool_read_img");
        expect(item?.kind).toBe("file_read");
        expect(item && "outputImages" in item).toBe(false);
        expect(await toolFiles()).toEqual([]);
        await handle.close();
    });

    test("the tool upsert with images is emitted before the turn completes", async () => {
        const { handle, ctrl, collector } = await startWithImages();
        pushToolUse(ctrl, "tool_mcp_2", "mcp__shots__capture", {});
        pushToolResult(ctrl, "tool_mcp_2", [
            { type: "image", mimeType: "image/png", data: pngBase64() },
        ]);
        pushSuccessResult(ctrl);
        await flushMicrotasks();

        const withImages = collector.events.findIndex(
            (e) =>
                e.type === "item.upsert" &&
                e.item.id === "tool_mcp_2" &&
                e.item.kind === "tool_call" &&
                (e.item.outputImages?.length ?? 0) === 1,
        );
        const completed = collector.events.findIndex((e) => e.type === "turn.completed");
        expect(withImages).toBeGreaterThanOrEqual(0);
        expect(completed).toBeGreaterThan(withImages);
        await handle.close();
    });
});

describe("ClaudeSdkDriver prompt images", () => {
    let dir: string;

    beforeEach(() => {
        dir = realpathSync(mkdtempSync(join(tmpdir(), "taskflow-claude-prompt-images-")));
    });

    afterEach(async () => {
        await rm(dir, { recursive: true, force: true });
    });

    const writeImage = (name: string, fill: number): { file: string; base64: string } => {
        const bytes = Buffer.alloc(32, fill);
        bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        const file = join(dir, name);
        writeFileSync(file, bytes);
        return { file, base64: bytes.toString("base64") };
    };

    const promptImage = (id: string, file: string): SdkPromptImage => ({
        id,
        name: `${id}.png`,
        mimeType: "image/png",
        sizeBytes: 32,
        width: 4,
        height: 2,
        file,
    });

    const userItems = (events: SdkStreamEvent[]) =>
        events.flatMap((e) =>
            e.type === "item.upsert" && e.item.kind === "user_message" ? [e.item] : [],
        );

    const promptContent = (ctrl: FakeQueryController, index: number) =>
        (ctrl.prompts[index].message as { content?: unknown }).content;

    async function start() {
        const { queryFn, getLast } = createFakeQueryFn();
        const driver = new ClaudeSdkDriver({
            queryFn,
            resolveExecutable: () => ({ kind: "native", executablePath: "/usr/local/bin/claude" }),
        });
        const collector = createEventCollector();
        const handle = await driver.start(makeStartCtx(), collector.callbacks);
        return { handle, ctrl: getLast(), collector };
    }

    const succeed = (ctrl: FakeQueryController) =>
        ctrl.pushMessage({
            type: "result",
            subtype: "success",
            is_error: false,
            session_id: "s1",
            total_cost_usd: 0,
            usage: { input_tokens: 1, output_tokens: 1 },
            modelUsage: {},
            result: "ok",
        } as unknown as SDKMessage);

    test("the handle takes images", async () => {
        const { handle } = await start();
        expect(handle.imageInput).toBe(true);
        await handle.close();
    });

    test("a prompt with one image sends a text block and a base64 image block and one user item with attachments", async () => {
        const { handle, ctrl, collector } = await start();
        const { file, base64 } = writeImage("a.png", 1);
        await handle.sendPrompt("What is this?", [promptImage("att-1", file)]);
        await flushMicrotasks();

        expect(ctrl.prompts).toHaveLength(1);
        expect(promptContent(ctrl, 0)).toEqual([
            { type: "text", text: "What is this?" },
            { type: "image", source: { type: "base64", media_type: "image/png", data: base64 } },
        ]);
        const items = userItems(collector.events);
        expect(items).toHaveLength(1);
        expect(items[0].text).toBe("What is this?");
        expect(items[0].attachments).toEqual([
            {
                id: "att-1",
                name: "att-1.png",
                mimeType: "image/png",
                sizeBytes: 32,
                width: 4,
                height: 2,
            },
        ]);
        expect(items[0].attachments?.[0]).not.toHaveProperty("file");
        await handle.close();
    });

    test("an image-only prompt sends no text block", async () => {
        const { handle, ctrl, collector } = await start();
        const { file, base64 } = writeImage("b.png", 2);
        await handle.sendPrompt("", [promptImage("att-2", file)]);
        await flushMicrotasks();

        expect(promptContent(ctrl, 0)).toEqual([
            { type: "image", source: { type: "base64", media_type: "image/png", data: base64 } },
        ]);
        const items = userItems(collector.events);
        expect(items).toHaveLength(1);
        expect(items[0].attachments?.[0]?.mimeType).toBe("image/png");
        await handle.close();
    });

    test("a queued prompt keeps its images and yields one user item when dispatched", async () => {
        const { handle, ctrl, collector } = await start();
        await handle.sendPrompt("First");
        const { file, base64 } = writeImage("c.png", 3);
        await handle.sendPrompt("Second", [promptImage("att-3", file)]);
        await flushMicrotasks();
        expect(ctrl.prompts).toHaveLength(1);
        expect(userItems(collector.events)).toHaveLength(1);

        succeed(ctrl);
        await flushMicrotasks();

        expect(ctrl.prompts).toHaveLength(2);
        expect(promptContent(ctrl, 1)).toEqual([
            { type: "text", text: "Second" },
            { type: "image", source: { type: "base64", media_type: "image/png", data: base64 } },
        ]);
        const items = userItems(collector.events);
        expect(items).toHaveLength(2);
        expect(items[0].attachments).toBeUndefined();
        expect(items[1].text).toBe("Second");
        expect(items[1].attachments?.map((a) => a.id)).toEqual(["att-3"]);
        await handle.close();
    });

    test("a plain text prompt keeps its payload shape and its user item has no attachments", async () => {
        const { handle, ctrl, collector } = await start();
        await handle.sendPrompt("Just text");
        await flushMicrotasks();

        expect(promptContent(ctrl, 0)).toEqual([{ type: "text", text: "Just text" }]);
        const items = userItems(collector.events);
        expect(items).toHaveLength(1);
        expect(items[0]).not.toHaveProperty("attachments");
        await handle.close();
    });

    test("a queued prompt whose image is gone fails its own turn and the next prompt still runs", async () => {
        const { handle, ctrl, collector } = await start();
        await handle.sendPrompt("First");
        await handle.sendPrompt("Broken", [promptImage("att-4", join(dir, "missing.png"))]);
        await handle.sendPrompt("Third");
        succeed(ctrl);
        await flushMicrotasks();

        const failed = collector.events.filter(
            (e) => e.type === "turn.completed" && e.status === "failed",
        );
        expect(failed).toHaveLength(1);
        expect(userItems(collector.events).map((i) => i.text)).toEqual([
            "First",
            "Broken",
            "Third",
        ]);
        expect(ctrl.prompts).toHaveLength(2);
        expect(promptContent(ctrl, 1)).toEqual([{ type: "text", text: "Third" }]);
        await handle.close();
    });
});
