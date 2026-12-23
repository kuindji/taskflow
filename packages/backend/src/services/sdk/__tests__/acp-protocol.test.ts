import { describe, expect, test } from "bun:test";
import acpFixtures from "./fixtures/acp-agents.json";
import {
    buildAntigravitySessionMeta,
    buildInitializeParams,
    encodePermissionResponse,
    normalizeConfigOptions,
    normalizePermissionRequest,
    normalizeSessionUpdate,
    parseInitializeResult,
    parseSessionSetupResponse,
    parseStructuredSearchOutputText,
    selectAutoApproveOptionId,
    selectConfigSetterRpc,
} from "../acp-protocol";

describe("acp-protocol", () => {
    test("buildInitializeParams sends dual v1 and v2 handshake fields", () => {
        const params = buildInitializeParams("0.19.6");
        expect(params.protocolVersion).toBe(2);
        expect(params.info).toEqual({ name: "taskflow", version: "0.19.6" });
        expect(params.capabilities).toEqual({ elicitation: { form: {} } });
        expect(params.clientInfo).toEqual({ name: "taskflow", version: "0.19.6" });
        expect(params.clientCapabilities).toEqual({ elicitation: { form: {} } });
    });

    test("parseInitializeResult parses real CLI fixtures for opencode, kimi, and antigravity", () => {
        const opencodeCaps = parseInitializeResult(acpFixtures.agents.opencode.initializeResult);
        expect(opencodeCaps.protocolGeneration).toBe(1);
        expect(opencodeCaps.agentName).toBe("OpenCode");
        expect(opencodeCaps.supportsLoadSession).toBe(true);
        expect(opencodeCaps.supportsSessionResume).toBe(true);
        expect(opencodeCaps.supportsV2Resume).toBe(false);
        expect(opencodeCaps.supportsAntigravitySystemPromptAppend).toBe(false);

        const kimiCaps = parseInitializeResult(acpFixtures.agents.kimi.initializeResult);
        expect(kimiCaps.protocolGeneration).toBe(1);
        expect(kimiCaps.agentName).toBe("Kimi Code CLI");
        expect(kimiCaps.supportsLoadSession).toBe(true);
        expect(kimiCaps.supportsSessionResume).toBe(true);
        expect(kimiCaps.supportsV2Resume).toBe(false);

        const agyCaps = parseInitializeResult(acpFixtures.agents.antigravity.initializeResult);
        expect(agyCaps.protocolGeneration).toBe(1);
        expect(agyCaps.agentName).toBe("Antigravity ACP Server");
        expect(agyCaps.supportsLoadSession).toBe(true);
        expect(agyCaps.supportsSessionResume).toBe(true);
        expect(agyCaps.supportsAntigravitySystemPromptAppend).toBe(true);

        const agyMeta = buildAntigravitySessionMeta(agyCaps, "Taskflow instructions");
        expect(agyMeta).toEqual({
            antigravity: { systemPrompt: { append: "Taskflow instructions" } },
        });
    });

    test("parseInitializeResult distinguishes v2 shape from v1 even when v1 reports protocolVersion 2", () => {
        // Real agents like older Antigravity versions can report protocolVersion: 2 with v1 agentCapabilities.
        const v1WithVersion2 = parseInitializeResult({
            protocolVersion: 2,
            agentInfo: { name: "Legacy Agent", version: "1.0.0" },
            agentCapabilities: { loadSession: true },
        });
        expect(v1WithVersion2.protocolGeneration).toBe(1);
        expect(v1WithVersion2.supportsLoadSession).toBe(true);
        expect(v1WithVersion2.supportsV2Resume).toBe(false);

        // True ACP v2 uses `info` + `capabilities.session`.
        const v2Caps = parseInitializeResult(acpFixtures.acpV2.initializeResult);
        expect(v2Caps.protocolGeneration).toBe(2);
        expect(v2Caps.agentName).toBe("Synthetic ACP v2 Agent");
        expect(v2Caps.supportsV2Resume).toBe(true);
        expect(v2Caps.supportsSessionResume).toBe(true);
        expect(v2Caps.supportsLoadSession).toBe(false);

        // Mixed handshake returning v2 `info` + legacy `agentCapabilities.loadSession` preserves load support.
        const mixedCaps = parseInitializeResult({
            protocolVersion: 2,
            info: { name: "Mixed Agent", version: "1.5.0" },
            agentCapabilities: { loadSession: true },
        });
        expect(mixedCaps.protocolGeneration).toBe(2);
        expect(mixedCaps.supportsV2Resume).toBe(false);
        expect(mixedCaps.supportsLoadSession).toBe(true);
    });

    test("selectConfigSetterRpc prefers session/set_config_option and falls back on v1 when absent", () => {
        const opencodeSetup = parseSessionSetupResponse(
            acpFixtures.agents.opencode.newSessionResult,
        );
        const opencodeSessionId = opencodeSetup.sessionId ?? "";
        expect(opencodeSessionId).not.toBe("");
        expect(
            selectConfigSetterRpc({
                sessionId: opencodeSessionId,
                protocolGeneration: 1,
                configOptions: opencodeSetup.configOptions,
                kind: "model",
                value: "anthropic/claude-opus-5",
            }),
        ).toEqual({
            method: "session/set_config_option",
            params: {
                sessionId: opencodeSessionId,
                configId: "model",
                value: "anthropic/claude-opus-5",
            },
        });
        // OpenCode exposes effort under id="effort", category="thought_level".
        expect(
            selectConfigSetterRpc({
                sessionId: opencodeSessionId,
                protocolGeneration: 1,
                configOptions: opencodeSetup.configOptions,
                kind: "effort",
                value: "high",
            }),
        ).toEqual({
            method: "session/set_config_option",
            params: {
                sessionId: opencodeSessionId,
                configId: "effort",
                value: "high",
            },
        });

        // Kimi 0.29.2 exposes configOptions (model, thinking/thought_level, mode) on new/load/resume.
        const kimiSetup = parseSessionSetupResponse(acpFixtures.agents.kimi.newSessionResult);
        const kimiSessionId = kimiSetup.sessionId ?? "";
        expect(kimiSessionId).toBe("session_kimi_1");
        expect(
            selectConfigSetterRpc({
                sessionId: kimiSessionId,
                protocolGeneration: 1,
                configOptions: kimiSetup.configOptions,
                kind: "model",
                value: "kimi-code/k2.5",
            }),
        ).toEqual({
            method: "session/set_config_option",
            params: { sessionId: "session_kimi_1", configId: "model", value: "kimi-code/k2.5" },
        });
        expect(
            selectConfigSetterRpc({
                sessionId: kimiSessionId,
                protocolGeneration: 1,
                configOptions: kimiSetup.configOptions,
                kind: "effort",
                value: "high",
            }),
        ).toEqual({
            method: "session/set_config_option",
            params: { sessionId: "session_kimi_1", configId: "thinking", value: "high" },
        });

        // Captured load/resume responses from opencode, kimi, and antigravity all parse cleanly.
        expect(
            parseSessionSetupResponse(acpFixtures.agents.opencode.loadSessionResult).configOptions
                .length,
        ).toBeGreaterThan(0);
        expect(
            parseSessionSetupResponse(acpFixtures.agents.opencode.resumeSessionResult).configOptions
                .length,
        ).toBeGreaterThan(0);
        expect(
            parseSessionSetupResponse(acpFixtures.agents.kimi.loadSessionResult).configOptions
                .length,
        ).toBe(3);
        expect(
            parseSessionSetupResponse(acpFixtures.agents.antigravity.loadSessionResult)
                .configOptions.length,
        ).toBeGreaterThan(0);
        expect(
            parseSessionSetupResponse(acpFixtures.agents.antigravity.resumeSessionResult)
                .configOptions.length,
        ).toBeGreaterThan(0);

        // Legacy v1 agents without configOptions fall back to session/set_model and session/set_mode.
        expect(
            selectConfigSetterRpc({
                sessionId: "legacy-v1",
                protocolGeneration: 1,
                configOptions: [],
                kind: "model",
                value: "legacy-model",
            }),
        ).toEqual({
            method: "session/set_model",
            params: { sessionId: "legacy-v1", modelId: "legacy-model" },
        });
        expect(
            selectConfigSetterRpc({
                sessionId: "legacy-v1",
                protocolGeneration: 1,
                configOptions: [],
                kind: "mode",
                value: "plan",
            }),
        ).toEqual({
            method: "session/set_mode",
            params: { sessionId: "legacy-v1", modeId: "plan" },
        });

        // ACP v2 normalizes `configId` and includes `type: "id"` on set_config_option.
        const v2Setup = parseSessionSetupResponse(acpFixtures.acpV2.newSessionResult);
        const v2SessionId = v2Setup.sessionId ?? "";
        expect(v2SessionId).toBe("v2-session-1");
        expect(
            selectConfigSetterRpc({
                sessionId: v2SessionId,
                protocolGeneration: 2,
                configOptions: v2Setup.configOptions,
                kind: "effort",
                value: "high",
            }),
        ).toEqual({
            method: "session/set_config_option",
            params: {
                sessionId: "v2-session-1",
                configId: "thinking",
                type: "id",
                value: "high",
            },
        });
    });

    test("normalizePermissionRequest preserves opaque optionIds and never relabels allow_always as allow_session", () => {
        for (const [label, sample] of [
            ["opencode", acpFixtures.agents.opencode.permissionRequestSample],
            ["kimi", acpFixtures.agents.kimi.permissionRequestSample],
            ["antigravity", acpFixtures.agents.antigravity.permissionRequestSample],
            ["acpV2", acpFixtures.acpV2.permissionRequestSample],
        ] as const) {
            const normalized = normalizePermissionRequest(sample, `req-${label}`);
            expect(normalized.decisions).toContain("allow_once");
            expect(normalized.decisions).toContain("allow_always");
            expect(normalized.decisions).toContain("deny");
            expect(normalized.decisions).not.toContain("allow_session");
            expect(normalized.optionIds.has("allow_session")).toBe(false);

            const allowAlwaysId = normalized.optionIds.get("allow_always");
            expect(allowAlwaysId).toBeDefined();
            expect(encodePermissionResponse("allow_always", normalized.optionIds)).toEqual({
                outcome: { outcome: "selected", optionId: allowAlwaysId ?? "" },
            });

            // Auto-approval prefers allow_once over allow_always.
            expect(selectAutoApproveOptionId(normalized.optionIds)).toBe(
                normalized.optionIds.get("allow_once"),
            );
        }

        // Kimi 0.29.2's `approve_always` is verified session-scoped and maps to `allow_session`
        // while preserving the exact opaque `approve_always` optionId.
        const kimiSessionPerm = normalizePermissionRequest(
            acpFixtures.agents.kimi.permissionRequestSample,
            "req-kimi-session",
            undefined,
            { agentType: "kimi" },
        );
        expect(kimiSessionPerm.decisions).toEqual(["allow_once", "allow_session", "deny"]);
        expect(encodePermissionResponse("allow_session", kimiSessionPerm.optionIds)).toEqual({
            outcome: { outcome: "selected", optionId: "approve_always" },
        });

        // Antigravity offers both reject_once and reject_always: deny should prefer reject_once.
        const agyPerm = normalizePermissionRequest(
            acpFixtures.agents.antigravity.permissionRequestSample,
            "req-agy",
        );
        expect(agyPerm.optionIds.get("deny")).toBe("reject_once");
        expect(agyPerm.requestKind).toBe("command");
        expect(agyPerm.command).toBe("bun test");

        // ACP v2 subject-based command permission request.
        const v2Perm = normalizePermissionRequest(
            acpFixtures.acpV2.permissionRequestSample,
            "req-v2",
        );
        expect(v2Perm.requestKind).toBe("command");
        expect(v2Perm.command).toBe("git status");
        expect(v2Perm.optionIds.get("allow_once")).toBe("v2-opt-once");
        expect(v2Perm.optionIds.get("allow_always")).toBe("v2-opt-always");
        expect(v2Perm.optionIds.get("deny")).toBe("v2-opt-reject");

        // When no reject option is offered, deny encodes cancelled.
        const noReject = normalizePermissionRequest(
            {
                sessionId: "s1",
                toolCall: { toolCallId: "t1", title: "Run", kind: "execute" },
                options: [{ optionId: "only-allow", name: "Allow", kind: "allow_once" }],
            },
            "req-no-reject",
        );
        expect(noReject.decisions).toEqual(["allow_once", "deny"]);
        expect(encodePermissionResponse("deny", noReject.optionIds)).toEqual({
            outcome: { outcome: "cancelled" },
        });

        // Kimi 0.29.2 AskUserQuestion over session/request_permission preserves question text and all choices
        const kimiQuestion = normalizePermissionRequest(
            acpFixtures.agents.kimi.askUserQuestionRequestSample,
            "req-kimi-q",
        );
        expect(kimiQuestion.userInput).toEqual({
            questionId: "turn1:ask-user",
            question: "Which database should we use?",
            options: [
                { optionId: "q0_opt_0", label: "SQLite", isApprove: true },
                { optionId: "q0_opt_1", label: "Postgres", isApprove: true },
            ],
            cancelOptionId: "q0_skip",
        });

        // Kimi 0.29.2 ExitPlanMode preserves plan markdown and distinct Approve / Revise / Reject and Exit options
        const kimiPlan = normalizePermissionRequest(
            {
                sessionId: "session_kimi_1",
                toolCall: {
                    toolCallId: "turn1:exit-plan",
                    title: "ExitPlanMode",
                    content: [
                        {
                            type: "content",
                            content: {
                                type: "text",
                                text: "## Plan\n1. Refactor module\n2. Add tests",
                            },
                        },
                    ],
                },
                options: [
                    { optionId: "plan_approve", name: "Approve", kind: "allow_once" },
                    { optionId: "plan_revise", name: "Revise", kind: "reject_once" },
                    {
                        optionId: "plan_reject_and_exit",
                        name: "Reject and Exit",
                        kind: "reject_once",
                    },
                ],
            },
            "req-kimi-plan",
        );
        expect(kimiPlan.requestKind).toBe("plan");
        expect(kimiPlan.proposedPlanMarkdown).toBe("## Plan\n1. Refactor module\n2. Add tests");
        expect(kimiPlan.userInput).toEqual({
            questionId: "turn1:exit-plan",
            question: "Review the proposed plan and choose how to proceed.",
            options: [
                { optionId: "plan_approve", label: "Approve", isApprove: true },
                { optionId: "plan_revise", label: "Revise", isApprove: false },
                { optionId: "plan_reject_and_exit", label: "Reject and Exit", isApprove: false },
            ],
            cancelOptionId: "plan_reject_and_exit",
        });

        // Kimi action description in toolCall.content without structured rawInput is preserved as detail
        const kimiContentDetail = normalizePermissionRequest(
            {
                sessionId: "session_kimi_1",
                toolCall: {
                    toolCallId: "tc-kimi-bash",
                    title: "Bash",
                    kind: "execute",
                    content: [
                        {
                            type: "content",
                            content: { type: "text", text: "Run git push origin main" },
                        },
                    ],
                },
                options: [
                    { optionId: "approve_once", name: "Approve once", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
            "req-kimi-detail",
            undefined,
            { agentType: "kimi" },
        );
        expect(kimiContentDetail.title).toBe("Bash");
        expect(kimiContentDetail.detail).toBe("Run git push origin main");
    });

    test("retains full tool output over 8,000 chars for SdkSessionManager getItemDetail paging", () => {
        const leadingError = "FATAL: compilation failed on line 1\n";
        const longTail = "x".repeat(9_500);
        const fullOutput = `${leadingError}${longTail}`;
        const normalized = normalizeSessionUpdate({
            sessionId: "s1",
            update: {
                sessionUpdate: "tool_call_update",
                toolCallId: "tc-big",
                kind: "execute",
                status: "completed",
                content: [{ type: "content", content: { type: "text", text: fullOutput } }],
            },
        });
        expect(normalized?.update.kind).toBe("tool_call_update");
        if (normalized?.update.kind === "tool_call_update") {
            expect(normalized.update.toolCall.outputText).toBe(fullOutput);
        }
    });

    test("normalizeSessionUpdate handles state_update, replay markers, chunks, tool calls, plans, and config updates", () => {
        const idleWithoutStopReason = normalizeSessionUpdate({
            sessionId: "v2-s1",
            update: { sessionUpdate: "state_update", state: "idle" },
        });
        expect(idleWithoutStopReason).toEqual({
            sessionId: "v2-s1",
            isReplay: false,
            update: { kind: "state_update", state: "idle" },
        });

        const idleWithStopReason = normalizeSessionUpdate({
            sessionId: "v2-s1",
            update: {
                sessionUpdate: "state_update",
                state: "idle",
                stopReason: "cancelled",
                usage: { inputTokens: 120, outputTokens: 45 },
            },
        });
        expect(idleWithStopReason).toEqual({
            sessionId: "v2-s1",
            isReplay: false,
            update: {
                kind: "state_update",
                state: "idle",
                stopReason: "cancelled",
                usage: { inputTokens: 120, outputTokens: 45 },
            },
        });

        const replayedChunk = normalizeSessionUpdate({
            sessionId: "v2-s1",
            _meta: { isReplay: true },
            update: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: "historical text" },
            },
        });
        expect(replayedChunk?.isReplay).toBe(true);
        expect(replayedChunk?.update).toEqual({
            kind: "agent_message_chunk",
            text: "historical text",
        });

        const v2ConfigUpdate = normalizeSessionUpdate({
            sessionId: "v2-s1",
            update: {
                sessionUpdate: "config_option_update",
                configOptions: [
                    {
                        configId: "model",
                        name: "Model",
                        category: "model",
                        type: "select",
                        currentValue: "v2-model-pro",
                        options: [{ value: "v2-model-pro", name: "Pro" }],
                    },
                ],
            },
        });
        expect(v2ConfigUpdate?.update).toEqual({
            kind: "config_option_update",
            configOptions: normalizeConfigOptions([
                {
                    configId: "model",
                    name: "Model",
                    category: "model",
                    type: "select",
                    currentValue: "v2-model-pro",
                    options: [{ value: "v2-model-pro", name: "Pro" }],
                },
            ]),
        });
    });

    test("agent commands keep their description and input hint, and drop nameless entries", () => {
        const normalized = normalizeSessionUpdate({
            sessionId: "s1",
            update: {
                sessionUpdate: "available_commands_update",
                availableCommands: [
                    { name: "review", description: "Review files", input: { hint: "[path]" } },
                    { name: "goal", description: "Set a goal", input: null },
                    { name: "bare" },
                    { description: "nameless" },
                    { name: "", description: "empty name" },
                    null,
                ],
            },
        });
        expect(normalized?.update).toEqual({
            kind: "available_commands_update",
            commands: [
                { name: "review", description: "Review files", argumentHint: "[path]" },
                { name: "goal", description: "Set a goal" },
                { name: "bare" },
            ],
        });
    });

    test("does not treat OpenCode usage_update context occupancy (used) as inputTokens", () => {
        const withCost = normalizeSessionUpdate({
            sessionId: "ses-1",
            update: {
                sessionUpdate: "usage_update",
                used: 14_500,
                size: 200_000,
                cost: { amount: 0.031, currency: "USD" },
            },
        });
        expect(withCost?.update).toEqual({
            kind: "usage_update",
            usage: { totalCostUsd: 0.031 },
            context: { contextTokens: 14_500, contextWindowTokens: 200_000 },
        });

        const occupancyOnly = normalizeSessionUpdate({
            sessionId: "ses-1",
            update: {
                sessionUpdate: "usage_update",
                used: 14_500,
                size: 200_000,
            },
        });
        expect(occupancyOnly?.update).toEqual({
            kind: "usage_update",
            context: { contextTokens: 14_500, contextWindowTokens: 200_000 },
        });
    });

    test("splits multi-file ACP diff patches per file and keeps unsplittable aggregate patches out of individual files", () => {
        const splitUpdate = normalizeSessionUpdate({
            sessionId: "ses-diff",
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-multi-patch",
                title: "Apply patch",
                kind: "edit",
                status: "completed",
                content: [
                    {
                        type: "diff",
                        patch: {
                            content:
                                "diff --git a/src/a.ts b/src/a.ts\n+1\ndiff --git a/src/b.ts b/src/b.ts\n+2",
                        },
                        changes: [
                            { path: "src/a.ts", operation: "modify" },
                            { path: "src/b.ts", operation: "add" },
                        ],
                    },
                ],
            },
        });

        expect(splitUpdate?.update.kind).toBe("tool_call");
        if (splitUpdate?.update.kind === "tool_call") {
            expect(splitUpdate.update.toolCall.changedPaths).toEqual(["src/a.ts", "src/b.ts"]);
            expect(splitUpdate.update.toolCall.diffs).toEqual([
                {
                    path: "src/a.ts",
                    operation: "edit",
                    patch: "diff --git a/src/a.ts b/src/a.ts\n+1",
                },
                {
                    path: "src/b.ts",
                    operation: "create",
                    patch: "diff --git a/src/b.ts b/src/b.ts\n+2",
                },
            ]);
        }

        // Unsplittable aggregate patch (no file headers) must NOT be attributed to the first file;
        // it is emitted once as a separate pathless aggregate entry.
        const aggregateUpdate = normalizeSessionUpdate({
            sessionId: "ses-diff",
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-aggregate-patch",
                title: "Apply patch",
                kind: "edit",
                status: "completed",
                content: [
                    {
                        type: "diff",
                        patch: {
                            content: "@@ -1 +1 @@\n-old\n+new",
                        },
                        changes: [
                            { path: "src/a.ts", operation: "modify" },
                            { path: "src/b.ts", operation: "add" },
                        ],
                    },
                ],
            },
        });

        expect(aggregateUpdate?.update.kind).toBe("tool_call");
        if (aggregateUpdate?.update.kind === "tool_call") {
            expect(aggregateUpdate.update.toolCall.diffs).toEqual([
                { path: "src/a.ts", operation: "edit" },
                { path: "src/b.ts", operation: "create" },
                { patch: "@@ -1 +1 @@\n-old\n+new" },
            ]);
        }
    });

    test("preserves deletion operations from OpenCode patchText when v1 diff has oldText and empty newText", () => {
        const update = normalizeSessionUpdate({
            sessionId: "ses-del",
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-del-1",
                title: "src/old.ts",
                kind: "edit",
                status: "completed",
                rawInput: {
                    patchText: "*** Begin Patch\n*** Delete File: src/old.ts\n*** End Patch",
                },
                content: [
                    {
                        type: "diff",
                        path: "/workspace/src/old.ts",
                        oldText: "export const obsolete = 1;\n",
                        newText: "",
                    },
                ],
            },
        });

        expect(update?.update.kind).toBe("tool_call");
        if (update?.update.kind === "tool_call") {
            expect(update.update.toolCall.diffs).toEqual([
                {
                    path: "/workspace/src/old.ts",
                    oldText: "export const obsolete = 1;\n",
                    newText: "",
                    operation: "delete",
                },
            ]);
        }
    });

    test("detects ACP v2 capabilities.session even when agentCapabilities is present and info is omitted", () => {
        const caps = parseInitializeResult({
            protocolVersion: 2,
            agentInfo: { name: "HybridAgent", version: "2.0.0" },
            agentCapabilities: { loadSession: true },
            capabilities: {
                session: {
                    prompt: { image: {} },
                },
            },
        });
        expect(caps.protocolGeneration).toBe(2);
        expect(caps.supportsV2Resume).toBe(true);
        expect(caps.supportsSessionResume).toBe(true);
        expect(caps.supportsLoadSession).toBe(true);
    });

    test("normalizePermissionRequest lists every target path or marks unknown targets explicitly", () => {
        const multiTarget = normalizePermissionRequest(
            {
                sessionId: "s1",
                description: "Modify workspace and external files",
                toolCall: {
                    toolCallId: "tc-multi",
                    title: "Edit files",
                    kind: "edit",
                    locations: [{ path: "/workspace/src/in.ts" }, { path: "/outside/secret.txt" }],
                },
                options: [
                    { optionId: "once", name: "Allow once", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
            "req-multi",
        );
        expect(multiTarget.filePath).toBeUndefined();
        expect(multiTarget.detail).toContain("/workspace/src/in.ts");
        expect(multiTarget.detail).toContain("/outside/secret.txt");

        const unknownTarget = normalizePermissionRequest(
            {
                sessionId: "s1",
                toolCall: {
                    toolCallId: "tc-unk",
                    title: "Edit files",
                    kind: "edit",
                    locations: [{ path: "/workspace/src/in.ts" }, { path: "~/secret.txt" }],
                },
                options: [
                    { optionId: "once", name: "Allow once", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
            "req-unk",
        );
        expect(unknownTarget.changedPaths).toBe("unknown");
        expect(unknownTarget.filePath).toBeUndefined();
        expect(unknownTarget.detail).toContain("Target paths: unknown");

        // Substring path names (`notes.md` vs `notes.md.bak`) must NEVER suppress explicit target list
        const substringTargets = normalizePermissionRequest(
            {
                sessionId: "s1",
                description: "Edit notes.md.bak",
                toolCall: {
                    toolCallId: "tc-substr",
                    title: "Edit notes",
                    kind: "edit",
                    locations: [{ path: "notes.md" }, { path: "notes.md.bak" }],
                },
                options: [
                    { optionId: "once", name: "Allow once", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
            "req-substr",
        );
        expect(substringTargets.filePath).toBeUndefined();
        expect(substringTargets.detail).toBe("Edit notes.md.bak\nnotes.md\nnotes.md.bak");
    });

    test("decodes Antigravity streamed turnUsage nested under _meta.antigravity.turnUsage", () => {
        const update = normalizeSessionUpdate({
            sessionId: "ses-agy",
            update: {
                sessionUpdate: "usage_update",
                used: 18_000,
                size: 200_000,
                _meta: {
                    antigravity: {
                        turnUsage: {
                            inputTokens: 120,
                            outputTokens: 45,
                            cachedReadTokens: 30,
                            cachedWriteTokens: 10,
                        },
                    },
                },
            },
        });
        expect(update?.update).toEqual({
            kind: "usage_update",
            turnUsage: {
                inputTokens: 120,
                outputTokens: 45,
                cacheReadTokens: 30,
                cacheWriteTokens: 10,
            },
            context: { contextTokens: 18_000, contextWindowTokens: 200_000 },
        });
    });

    test("matches patch operations to exact workspace path (index.ts vs src/index.ts) and preserves >4 MiB tool output for paging", () => {
        const patchUpdate = normalizeSessionUpdate(
            {
                sessionId: "ses-patch-exact",
                update: {
                    sessionUpdate: "tool_call",
                    toolCallId: "tc-patch-exact",
                    title: "Patch",
                    kind: "edit",
                    status: "completed",
                    rawInput: {
                        patchText: [
                            "*** Begin Patch",
                            "*** Delete File: index.ts",
                            "*** Update File: src/index.ts",
                            "@@",
                            "-old",
                            "+new",
                            "*** End Patch",
                        ].join("\n"),
                    },
                    content: [
                        {
                            type: "diff",
                            path: "/workspace/index.ts",
                            oldText: "legacy",
                            newText: "",
                        },
                        {
                            type: "diff",
                            path: "/workspace/src/index.ts",
                            oldText: "old",
                            newText: "new",
                        },
                    ],
                },
            },
            { workspaceRoot: "/workspace" },
        );
        expect(patchUpdate?.update.kind).toBe("tool_call");
        if (patchUpdate?.update.kind === "tool_call") {
            expect(
                patchUpdate.update.toolCall.diffs.map((d) => ({
                    path: d.path,
                    operation: d.operation,
                })),
            ).toEqual([
                { path: "/workspace/index.ts", operation: "delete" },
                { path: "/workspace/src/index.ts", operation: "edit" },
            ]);
        }

        // Also works via longest-suffix match when workspaceRoot is omitted
        const withoutRoot = normalizeSessionUpdate({
            sessionId: "ses-patch-exact",
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-patch-noroot",
                title: "Patch",
                kind: "edit",
                status: "completed",
                rawInput: {
                    patchText: [
                        "*** Begin Patch",
                        "*** Delete File: index.ts",
                        "*** Update File: src/index.ts",
                        "@@",
                        "-old",
                        "+new",
                        "*** End Patch",
                    ].join("\n"),
                },
                content: [
                    {
                        type: "diff",
                        path: "/workspace/index.ts",
                        oldText: "legacy",
                        newText: "",
                    },
                    {
                        type: "diff",
                        path: "/workspace/src/index.ts",
                        oldText: "old",
                        newText: "new",
                    },
                ],
            },
        });
        if (withoutRoot?.update.kind === "tool_call") {
            expect(
                withoutRoot.update.toolCall.diffs.map((d) => ({
                    path: d.path,
                    operation: d.operation,
                })),
            ).toEqual([
                { path: "/workspace/index.ts", operation: "delete" },
                { path: "/workspace/src/index.ts", operation: "edit" },
            ]);
        }

        // >4 MiB tool output preserves its complete tail for SdkSessionManager getItemDetail
        const hugeOutput = `${"A".repeat(4_620_000)}FINAL_BUILD_SUMMARY`;
        const hugeUpdate = normalizeSessionUpdate({
            sessionId: "ses-huge",
            update: {
                sessionUpdate: "tool_call_update",
                toolCallId: "tc-huge",
                kind: "execute",
                status: "completed",
                content: [
                    {
                        type: "content",
                        content: { type: "text", text: hugeOutput },
                    },
                ],
            },
        });
        expect(hugeUpdate?.update.kind).toBe("tool_call_update");
        if (hugeUpdate?.update.kind === "tool_call_update") {
            expect(hugeUpdate.update.toolCall.outputText?.length).toBe(hugeOutput.length);
            expect(hugeUpdate.update.toolCall.outputText?.endsWith("FINAL_BUILD_SUMMARY")).toBe(
                true,
            );
        }

        // Empty-file edit (`oldText: ""`) is reported as `edit`; missing `oldText` is `create`
        const emptyFileEdit = normalizeSessionUpdate({
            sessionId: "ses-empty-edit",
            update: {
                sessionUpdate: "tool_call_update",
                toolCallId: "tc-empty-edit",
                kind: "edit",
                status: "completed",
                content: [
                    {
                        type: "diff",
                        path: "notes.md",
                        oldText: "",
                        newText: "hello\n",
                    },
                    {
                        type: "diff",
                        path: "brand-new.md",
                        newText: "created\n",
                    },
                ],
            },
        });
        expect(emptyFileEdit?.update.kind).toBe("tool_call_update");
        if (emptyFileEdit?.update.kind === "tool_call_update") {
            expect(
                emptyFileEdit.update.toolCall.diffs.map((d) => ({
                    path: d.path,
                    operation: d.operation,
                })),
            ).toEqual([
                { path: "notes.md", operation: "edit" },
                { path: "brand-new.md", operation: "create" },
            ]);
        }

        // Command argv arrays preserve argument boundaries (spaces, quotes, empty args)
        const spacedArg = normalizePermissionRequest(
            {
                sessionId: "s1",
                toolCall: {
                    toolCallId: "tc-argv-1",
                    kind: "execute",
                    rawInput: { command: ["rm", "-rf", "/tmp/a b"] },
                },
                options: [
                    { optionId: "once", name: "Allow once", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
            "req-argv-1",
        );
        const splitArgs = normalizePermissionRequest(
            {
                sessionId: "s1",
                toolCall: {
                    toolCallId: "tc-argv-2",
                    kind: "execute",
                    rawInput: { command: ["rm", "-rf", "/tmp/a", "b"] },
                },
                options: [
                    { optionId: "once", name: "Allow once", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
            "req-argv-2",
        );
        expect(spacedArg.command).toBe("rm -rf '/tmp/a b'");
        expect(splitArgs.command).toBe("rm -rf /tmp/a b");
        expect(spacedArg.command).not.toBe(splitArgs.command);

        // Relative sibling patch paths (`../shared/index.ts`) resolve against workspaceRoot so
        // deleting root `index.ts` never mislabels `/repo/shared/index.ts` via suffix matching.
        const siblingPatch = normalizeSessionUpdate(
            {
                sessionId: "ses-sibling",
                update: {
                    sessionUpdate: "tool_call",
                    toolCallId: "tc-sibling",
                    kind: "edit",
                    status: "completed",
                    rawInput: {
                        patchText: [
                            "*** Begin Patch",
                            "*** Delete File: index.ts",
                            "*** Update File: ../shared/index.ts",
                            "@@",
                            "-old",
                            "+new",
                            "*** End Patch",
                        ].join("\n"),
                    },
                    content: [
                        {
                            type: "diff",
                            path: "/repo/app/index.ts",
                            oldText: "legacy",
                            newText: "",
                        },
                        {
                            type: "diff",
                            path: "/repo/shared/index.ts",
                            oldText: "old",
                            newText: "new",
                        },
                    ],
                },
            },
            { workspaceRoot: "/repo/app" },
        );
        expect(siblingPatch?.update.kind).toBe("tool_call");
        if (siblingPatch?.update.kind === "tool_call") {
            expect(
                siblingPatch.update.toolCall.diffs.map((d) => ({
                    path: d.path,
                    operation: d.operation,
                })),
            ).toEqual([
                { path: "/repo/app/index.ts", operation: "delete" },
                { path: "/repo/shared/index.ts", operation: "edit" },
            ]);
        }
    });

    test("keeps multi-file or unattributable v2 patches off single-file change entries", () => {
        const multiFilePatch = [
            "diff --git a/src/main.ts b/src/main.ts",
            "--- a/src/main.ts",
            "+++ b/src/main.ts",
            "@@ -1 +1 @@",
            "-old",
            "+new",
            "diff --git a/../outside.md b/../outside.md",
            "--- a/../outside.md",
            "+++ b/../outside.md",
            "@@ -1 +1 @@",
            "-a",
            "+b",
        ].join("\n");
        const multiResult = normalizeSessionUpdate(
            {
                sessionId: "ses-single-change-multi-patch",
                update: {
                    sessionUpdate: "tool_call",
                    toolCallId: "tc-multi",
                    title: "Edit",
                    kind: "edit",
                    status: "completed",
                    content: [
                        {
                            type: "diff",
                            changes: [{ path: "src/main.ts", operation: "modify" }],
                            patch: { content: multiFilePatch },
                        },
                    ],
                },
            },
            { workspaceRoot: "/repo/app" },
        );
        expect(multiResult?.update.kind).toBe("tool_call");
        if (multiResult?.update.kind === "tool_call") {
            expect(multiResult.update.toolCall.diffs).toEqual([
                { path: "src/main.ts", operation: "edit" },
                { patch: multiFilePatch },
            ]);
        }

        // Sibling suffix path (`main.ts` vs `src/main.ts`) also must not collapse onto `src/main.ts`.
        const suffixMismatchPatch = [
            "diff --git a/src/main.ts b/src/main.ts",
            "--- a/src/main.ts",
            "+++ b/src/main.ts",
            "@@ -1 +1 @@",
            "-a",
            "+b",
            "diff --git a/main.ts b/main.ts",
            "--- a/main.ts",
            "+++ b/main.ts",
            "@@ -1 +1 @@",
            "-x",
            "+y",
        ].join("\n");
        const suffixResult = normalizeSessionUpdate({
            sessionId: "ses-single-change-suffix-patch",
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-suffix",
                title: "Edit",
                kind: "edit",
                status: "completed",
                content: [
                    {
                        type: "diff",
                        changes: [{ path: "src/main.ts", operation: "modify" }],
                        patch: { content: suffixMismatchPatch },
                    },
                ],
            },
        });
        expect(suffixResult?.update.kind).toBe("tool_call");
        if (suffixResult?.update.kind === "tool_call") {
            expect(suffixResult.update.toolCall.diffs).toEqual([
                { path: "src/main.ts", operation: "edit" },
                { patch: suffixMismatchPatch },
            ]);
        }

        // Single-file patch cleanly attributed to the declared file stays attached.
        const cleanSinglePatch = [
            "diff --git a/src/main.ts b/src/main.ts",
            "--- a/src/main.ts",
            "+++ b/src/main.ts",
            "@@ -1 +1 @@",
            "-old",
            "+new",
        ].join("\n");
        const cleanResult = normalizeSessionUpdate(
            {
                sessionId: "ses-single-change-clean-patch",
                update: {
                    sessionUpdate: "tool_call",
                    toolCallId: "tc-clean",
                    title: "Edit",
                    kind: "edit",
                    status: "completed",
                    content: [
                        {
                            type: "diff",
                            changes: [{ path: "src/main.ts", operation: "modify" }],
                            patch: { content: cleanSinglePatch },
                        },
                    ],
                },
            },
            { workspaceRoot: "/repo/app" },
        );
        expect(cleanResult?.update.kind).toBe("tool_call");
        if (cleanResult?.update.kind === "tool_call") {
            expect(cleanResult.update.toolCall.diffs).toEqual([
                { path: "src/main.ts", operation: "edit", patch: cleanSinglePatch },
            ]);
        }
    });

    test("preserves literal a/ and b/ directories and indexes 2,500-file ACP v2 patches in linear time", () => {
        // 1. Literal `notes.txt`, `a/notes.txt`, and `b/notes.txt` stay distinct under Git diffs.
        const abGitPatch = [
            "diff --git a/notes.txt b/notes.txt",
            "--- a/notes.txt",
            "+++ b/notes.txt",
            "@@ -1 +1 @@",
            "-root-old",
            "+root-new",
            "diff --git a/a/notes.txt b/a/notes.txt",
            "--- a/a/notes.txt",
            "+++ b/a/notes.txt",
            "@@ -1 +1 @@",
            "-a-old",
            "+a-new",
            "diff --git a/b/notes.txt b/b/notes.txt",
            "--- a/b/notes.txt",
            "+++ b/b/notes.txt",
            "@@ -1 +1 @@",
            "-b-old",
            "+b-new",
        ].join("\n");
        const abGitResult = normalizeSessionUpdate(
            {
                sessionId: "ses-literal-ab-git",
                update: {
                    sessionUpdate: "tool_call",
                    toolCallId: "tc-ab-git",
                    title: "Edit notes",
                    kind: "edit",
                    status: "completed",
                    content: [
                        {
                            type: "diff",
                            changes: [
                                { path: "notes.txt", operation: "modify" },
                                { path: "a/notes.txt", operation: "modify" },
                                { path: "b/notes.txt", operation: "modify" },
                            ],
                            patch: { content: abGitPatch },
                        },
                    ],
                },
            },
            { workspaceRoot: "/repo/app" },
        );
        expect(abGitResult?.update.kind).toBe("tool_call");
        if (abGitResult?.update.kind === "tool_call") {
            expect(abGitResult.update.toolCall.diffs.length).toBe(3);
            expect(abGitResult.update.toolCall.diffs[0]?.path).toBe("notes.txt");
            expect(abGitResult.update.toolCall.diffs[0]?.patch).toContain("+root-new");
            expect(abGitResult.update.toolCall.diffs[1]?.path).toBe("a/notes.txt");
            expect(abGitResult.update.toolCall.diffs[1]?.patch).toContain("+a-new");
            expect(abGitResult.update.toolCall.diffs[2]?.path).toBe("b/notes.txt");
            expect(abGitResult.update.toolCall.diffs[2]?.patch).toContain("+b-new");
        }

        // 2. Literal `notes.txt` and `a/notes.txt` also stay distinct under `apply_patch`.
        const abApplyPatch = [
            "*** Begin Patch",
            "*** Update File: notes.txt",
            "@@",
            "-r0",
            "+r1",
            "*** Update File: a/notes.txt",
            "@@",
            "-a0",
            "+a1",
            "*** End Patch",
        ].join("\n");
        const abApplyResult = normalizeSessionUpdate({
            sessionId: "ses-literal-ab-apply",
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-ab-apply",
                title: "Apply patch",
                kind: "edit",
                status: "completed",
                content: [
                    {
                        type: "diff",
                        changes: [
                            { path: "notes.txt", operation: "modify" },
                            { path: "a/notes.txt", operation: "modify" },
                        ],
                        patch: { content: abApplyPatch },
                    },
                ],
            },
        });
        expect(abApplyResult?.update.kind).toBe("tool_call");
        if (abApplyResult?.update.kind === "tool_call") {
            expect(abApplyResult.update.toolCall.diffs.length).toBe(2);
            expect(abApplyResult.update.toolCall.diffs[0]?.patch).toContain("+r1");
            expect(abApplyResult.update.toolCall.diffs[1]?.patch).toContain("+a1");
        }

        // 3. 2,500-file ACP v2 update normalizes in linear time with pre-indexed path lookup.
        const count = 2_500;
        const manyChanges = Array.from({ length: count }, (_, idx) => ({
            path: `src/dir-${idx % 50}/file-${idx}.ts`,
            operation: "modify",
        }));
        const manyPatch = Array.from(
            { length: count },
            (_, idx) =>
                `diff --git a/src/dir-${idx % 50}/file-${idx}.ts b/src/dir-${idx % 50}/file-${idx}.ts\n` +
                `--- a/src/dir-${idx % 50}/file-${idx}.ts\n` +
                `+++ b/src/dir-${idx % 50}/file-${idx}.ts\n` +
                `@@ -1 +1 @@\n-old-${idx}\n+new-${idx}`,
        ).join("\n");
        const startedAt = performance.now();
        const manyResult = normalizeSessionUpdate(
            {
                sessionId: "ses-many-files",
                update: {
                    sessionUpdate: "tool_call",
                    toolCallId: "tc-2500",
                    title: "Bulk refactor",
                    kind: "edit",
                    status: "completed",
                    content: [
                        {
                            type: "diff",
                            changes: manyChanges,
                            patch: { content: manyPatch },
                        },
                    ],
                },
            },
            { workspaceRoot: "/repo/app" },
        );
        const elapsedMs = performance.now() - startedAt;
        expect(elapsedMs).toBeLessThan(250);
        expect(manyResult?.update.kind).toBe("tool_call");
        if (manyResult?.update.kind === "tool_call") {
            expect(manyResult.update.toolCall.diffs.length).toBe(count);
            expect(manyResult.update.toolCall.diffs[0]?.patch).toContain("+new-0");
            expect(manyResult.update.toolCall.diffs[count - 1]?.patch).toContain(
                `+new-${count - 1}`,
            );
        }
    });

    test("preserves opaque permission optionIds verbatim without trimming whitespace", () => {
        const normalized = normalizePermissionRequest(
            {
                sessionId: "ses-verbatim-opt",
                toolCall: {
                    toolCallId: "tc-opt",
                    title: "Edit file",
                    kind: "edit",
                    locations: [{ path: "src/a.ts" }],
                },
                options: [
                    { optionId: " allow-1 ", name: "Allow", kind: "allow_once" },
                    { optionId: "allow-1", name: "Deny", kind: "reject_once" },
                ],
            },
            "77",
        );
        expect(normalized.optionIds.get("allow_once")).toBe(" allow-1 ");
        expect(normalized.optionIds.get("deny")).toBe("allow-1");
        expect(encodePermissionResponse("allow_once", normalized.optionIds)).toEqual({
            outcome: { outcome: "selected", optionId: " allow-1 " },
        });
        expect(encodePermissionResponse("deny", normalized.optionIds)).toEqual({
            outcome: { outcome: "selected", optionId: "allow-1" },
        });

        // Requests with >64 target files mark `detailTruncated: true` so approval is withheld.
        const sixtyFiveLocations = Array.from({ length: 65 }, (_, i) => ({
            path: `src/file-${i}.ts`,
        }));
        const truncated = normalizePermissionRequest(
            {
                sessionId: "ses-65-files",
                toolCall: {
                    toolCallId: "tc-65",
                    title: "Bulk edit",
                    kind: "edit",
                    locations: sixtyFiveLocations,
                },
                options: [
                    { optionId: "allow", name: "Allow", kind: "allow_once" },
                    { optionId: "deny", name: "Deny", kind: "reject_once" },
                ],
            },
            "78",
        );
        expect(truncated.detailTruncated).toBe(true);
        expect(truncated.detail).toContain("... and 1 more file");
    });

    test("ignores hunk body lines starting with +++ or --- when attributing patch sections", () => {
        // An added `++ notes.txt` line (`+++ notes.txt` in unified diff) inside an undeclared
        // `doc.txt` section MUST NOT spoof attribution onto `notes.txt`.
        const spoofedPatch = [
            "diff --git a/notes.txt b/notes.txt",
            "--- a/notes.txt",
            "+++ b/notes.txt",
            "@@ -1 +1 @@",
            "-old-note",
            "+new-note",
            "diff --git a/doc.txt b/doc.txt",
            "--- a/doc.txt",
            "+++ b/doc.txt",
            "@@ -1 +1,2 @@",
            " line1",
            "+++ notes.txt",
        ].join("\n");

        const result = normalizeSessionUpdate(
            {
                sessionId: "ses-r64-hunk-spoof",
                update: {
                    sessionUpdate: "tool_call",
                    toolCallId: "tc-spoof",
                    title: "Edit",
                    kind: "edit",
                    status: "completed",
                    content: [
                        {
                            type: "diff",
                            changes: [{ path: "notes.txt", operation: "modify" }],
                            patch: { content: spoofedPatch },
                        },
                    ],
                },
            },
            { workspaceRoot: "/repo/app" },
        );
        expect(result?.update.kind).toBe("tool_call");
        if (result?.update.kind === "tool_call") {
            expect(result.update.toolCall.diffs).toEqual([
                { path: "notes.txt", operation: "edit" },
                { patch: spoofedPatch },
            ]);
        }

        // A 257-file patch passed ONLY in `rawInput.patchText` (overflowing the 256-path
        // verification cap) still preserves bounded known target previews and marks
        // `detailTruncated: true` so approval is withheld.
        const patch257 = [
            "*** Begin Patch",
            ...Array.from({ length: 257 }, (_, i) => `*** Update File: src/f-${i}.ts\n@@\n-a\n+b`),
            "*** End Patch",
        ].join("\n");
        const perm257 = normalizePermissionRequest(
            {
                sessionId: "ses-r65-257",
                toolCall: {
                    toolCallId: "tc-257",
                    title: "Apply patch",
                    kind: "edit",
                    rawInput: { patchText: patch257 },
                },
                options: [
                    { optionId: "allow", name: "Allow", kind: "allow_once" },
                    { optionId: "deny", name: "Deny", kind: "reject_once" },
                ],
            },
            "79",
        );
        expect(perm257.changedPaths).toBe("unknown");
        expect(perm257.detailTruncated).toBe(true);
        expect(perm257.detail).toContain("src/f-0.ts");
        expect(perm257.detail).toContain("... and 193 more files");

        // 33 files reported as absolute paths in `locations` AND workspace-relative paths in
        // `rawInput.patchText` deduplicate to 33 targets (NOT 66 -> no false `detailTruncated`).
        const locations33 = Array.from({ length: 33 }, (_, i) => ({
            path: `/repo/app/src/f-${i}.ts`,
        }));
        const patch33 = [
            "*** Begin Patch",
            ...Array.from({ length: 33 }, (_, i) => `*** Update File: src/f-${i}.ts\n@@\n-a\n+b`),
            "*** End Patch",
        ].join("\n");
        const perm33WithRoot = normalizePermissionRequest(
            {
                sessionId: "ses-r66-33-root",
                toolCall: {
                    toolCallId: "tc-33-root",
                    title: "Apply patch",
                    kind: "edit",
                    locations: locations33,
                    rawInput: { patchText: patch33 },
                },
                options: [
                    { optionId: "allow", name: "Allow", kind: "allow_once" },
                    { optionId: "deny", name: "Deny", kind: "reject_once" },
                ],
            },
            "80",
            undefined,
            { workspaceRoot: "/repo/app" },
        );
        expect(perm33WithRoot.detailTruncated).toBeUndefined();
        expect(perm33WithRoot.detail?.split("\n").length).toBe(33);

        // Paths containing `..` (e.g. `link/../secret.txt` vs `/repo/app/secret.txt`) MUST NEVER
        // be lexically collapsed because a workspace symlink can make them point to distinct files.
        const permSymlinkTraversal = normalizePermissionRequest(
            {
                sessionId: "ses-r67-symlink",
                toolCall: {
                    toolCallId: "tc-symlink",
                    title: "Edit files",
                    kind: "edit",
                    locations: [{ path: "/repo/app/secret.txt" }, { path: "link/../secret.txt" }],
                },
                options: [
                    { optionId: "allow", name: "Allow", kind: "allow_once" },
                    { optionId: "deny", name: "Deny", kind: "reject_once" },
                ],
            },
            "81",
            undefined,
            { workspaceRoot: "/repo/app" },
        );
        expect(permSymlinkTraversal.detail).toContain("/repo/app/secret.txt");
        expect(permSymlinkTraversal.detail).toContain("link/../secret.txt");

        // Filenames differing only by leading whitespace and Windows drive-rooted paths (`\a.ts`)
        // MUST stay distinct in approval previews.
        const permWhitespace = normalizePermissionRequest(
            {
                sessionId: "ses-r69-ws",
                toolCall: {
                    toolCallId: "tc-ws",
                    title: "Edit files",
                    kind: "edit",
                    locations: [{ path: " file.txt" }, { path: "file.txt" }],
                },
                options: [
                    { optionId: "allow", name: "Allow", kind: "allow_once" },
                    { optionId: "deny", name: "Deny", kind: "reject_once" },
                ],
            },
            "82",
            undefined,
            { workspaceRoot: "/repo/app" },
        );
        expect(permWhitespace.detail?.split("\n")).toEqual([" file.txt", "file.txt"]);

        const permWinDriveRooted = normalizePermissionRequest(
            {
                sessionId: "ses-r69-win-root",
                toolCall: {
                    toolCallId: "tc-win-root",
                    title: "Edit files",
                    kind: "edit",
                    locations: [
                        { path: "\\foo.ts" },
                        { path: "C:\\Users\\dev\\workspace\\foo.ts" },
                    ],
                },
                options: [
                    { optionId: "allow", name: "Allow", kind: "allow_once" },
                    { optionId: "deny", name: "Deny", kind: "reject_once" },
                ],
            },
            "83",
            undefined,
            { workspaceRoot: "C:\\Users\\dev\\workspace" },
        );
        expect(permWinDriveRooted.detail).toContain("\\foo.ts");
        expect(permWinDriveRooted.detail).toContain("C:\\Users\\dev\\workspace\\foo.ts");

        // Ordinary edit/command permission requests offering multiple `allow_once` options MUST
        // stay in the guarded approval flow (NOT route to `user_input`).
        const multiAllowEdit = normalizePermissionRequest(
            {
                sessionId: "ses-r71-multi-allow",
                toolCall: {
                    toolCallId: "tc-multi-allow",
                    title: "Edit files",
                    kind: "edit",
                    locations: Array.from({ length: 65 }, (_, i) => ({ path: `src/f-${i}.ts` })),
                },
                options: [
                    { optionId: "allow_once_fast", name: "Allow once", kind: "allow_once" },
                    { optionId: "allow_once_alt", name: "Allow once (alt)", kind: "allow_once" },
                    { optionId: "deny", name: "Deny", kind: "reject_once" },
                ],
            },
            "84",
            undefined,
            { workspaceRoot: "/repo/app" },
        );
        expect(multiAllowEdit.userInput).toBeUndefined();
        expect(multiAllowEdit.detailTruncated).toBe(true);
        expect(multiAllowEdit.requestKind).toBe("file_change");

        // Multi-file unified diff editing `report.md` and `report.md ` preserves trailing
        // whitespace in patch headers so each file card gets its own hunk.
        const trailingWsUnified = [
            "--- report.md\t2026-01-01",
            "+++ report.md\t2026-01-02",
            "@@ -1 +1 @@",
            "-plain-old",
            "+plain-new",
            "--- report.md \t2026-01-01",
            "+++ report.md \t2026-01-02",
            "@@ -1 +1 @@",
            "-spaced-old",
            "+spaced-new",
        ].join("\n");
        const wsSplitResult = normalizeSessionUpdate(
            {
                sessionId: "ses-r71-ws-hunks",
                update: {
                    sessionUpdate: "tool_call",
                    toolCallId: "tc-ws-hunks",
                    title: "Edit reports",
                    kind: "edit",
                    status: "completed",
                    content: [
                        {
                            type: "diff",
                            changes: [
                                { path: "report.md", operation: "modify" },
                                { path: "report.md ", operation: "modify" },
                            ],
                            patch: { content: trailingWsUnified },
                        },
                    ],
                },
            },
            { workspaceRoot: "/repo/app" },
        );
        expect(wsSplitResult?.update.kind).toBe("tool_call");
        if (wsSplitResult?.update.kind === "tool_call") {
            expect(wsSplitResult.update.toolCall.diffs.length).toBe(2);
            expect(wsSplitResult.update.toolCall.diffs[0]?.path).toBe("report.md");
            expect(wsSplitResult.update.toolCall.diffs[0]?.patch).toContain("+plain-new");
            expect(wsSplitResult.update.toolCall.diffs[1]?.path).toBe("report.md ");
            expect(wsSplitResult.update.toolCall.diffs[1]?.patch).toContain("+spaced-new");
        }

        // Trailing whitespace in shell `cwd` is preserved verbatim in approval details.
        const spacedCwdPerm = normalizePermissionRequest(
            {
                sessionId: "ses-r72-cwd",
                toolCall: {
                    toolCallId: "tc-cwd-space",
                    title: "Run shell",
                    kind: "execute",
                    rawInput: { command: "ls", cwd: "/work/project " },
                },
                options: [
                    { optionId: "allow", name: "Allow", kind: "allow_once" },
                    { optionId: "deny", name: "Deny", kind: "reject_once" },
                ],
            },
            "85",
        );
        expect(spacedCwdPerm.cwd).toBe("/work/project ");
        expect(spacedCwdPerm.detail).toContain("Working directory: /work/project ");

        // ACP v2 `copy` operation maps to `"create"` and is NOT overwritten to `"rename"` even
        // when the enclosing tool kind is `"move"` OR when `rawInput.patchText` describes an
        // update to the destination path.
        const copyUpdate = normalizeSessionUpdate(
            {
                sessionId: "ses-r72-copy",
                update: {
                    sessionUpdate: "tool_call",
                    toolCallId: "tc-copy",
                    title: "Copy file",
                    kind: "move",
                    status: "completed",
                    rawInput: {
                        patchText:
                            "*** Begin Patch\n*** Update File: src/copy.ts\n@@\n-old\n+new\n*** End Patch",
                    },
                    content: [
                        {
                            type: "diff",
                            changes: [
                                {
                                    operation: "copy",
                                    oldPath: "src/orig.ts",
                                    path: "src/copy.ts",
                                },
                            ],
                        },
                    ],
                },
            },
            { workspaceRoot: "/repo/app" },
        );
        expect(copyUpdate?.update.kind).toBe("tool_call");
        if (copyUpdate?.update.kind === "tool_call") {
            expect(copyUpdate.update.toolCall.diffs).toEqual([
                { path: "src/copy.ts", oldPath: "src/orig.ts", operation: "create" },
            ]);
        }

        // Grouped grep recognizes extensionless root files (e.g. `Dockerfile:`) and never carries
        // `lastMatchPath` across an unrecognized prose header.
        const groupedExtless = parseStructuredSearchOutputText(
            "Found 2 matches\nsrc/a.ts:\n  Line 1: alpha\nDockerfile:\n  Line 5: FROM node:22\n",
        );
        expect(groupedExtless.matches).toEqual([
            { path: "src/a.ts", line: 1, preview: "alpha" },
            { path: "Dockerfile", line: 5, preview: "FROM node:22" },
        ]);
        expect(groupedExtless.unparsedOutput).toBeUndefined();

        const groupedUnknownHeader = parseStructuredSearchOutputText(
            "src/a.ts:\n  Line 1: alpha\nUnrecognized heading:\n  Line 5: stray\n",
        );
        expect(groupedUnknownHeader.matches).toEqual([
            { path: "src/a.ts", line: 1, preview: "alpha" },
        ]);
        expect(groupedUnknownHeader.unparsedOutput).toBeDefined();
    });

    describe("tool-output image blocks", () => {
        const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString(
            "base64",
        );

        test("tool_call_update content images become image blocks, not text", () => {
            const parsed = normalizeSessionUpdate({
                sessionId: "s1",
                update: {
                    sessionUpdate: "tool_call_update",
                    toolCallId: "tc-1",
                    status: "completed",
                    content: [
                        { type: "content", content: { type: "text", text: "shot" } },
                        {
                            type: "content",
                            content: { type: "image", mimeType: "image/png", data: png },
                        },
                    ],
                },
            });
            expect(parsed?.update.kind).toBe("tool_call_update");
            if (parsed?.update.kind !== "tool_call_update") return;
            expect(parsed.update.toolCall.outputText).toBe("shot");
            expect(parsed.update.toolCall.images).toEqual([{ base64: png, mimeType: "image/png" }]);
        });

        test("an image without data or a non-raster image keeps its text form", () => {
            const parsed = normalizeSessionUpdate({
                sessionId: "s1",
                update: {
                    sessionUpdate: "tool_call_update",
                    toolCallId: "tc-1",
                    content: [
                        {
                            type: "content",
                            content: { type: "image", mimeType: "image/svg+xml", data: "PHN2Zz4=" },
                        },
                    ],
                },
            });
            if (parsed?.update.kind !== "tool_call_update") throw new Error("wrong kind");
            expect(parsed.update.toolCall.images).toBeUndefined();
            expect(parsed.update.toolCall.outputText).toBe("[ACP image (image/svg+xml)]");
        });

        test("content chunks carry images, also mixed with text in one chunk", () => {
            const single = normalizeSessionUpdate({
                sessionId: "s1",
                update: {
                    sessionUpdate: "tool_call_content_chunk",
                    toolCallId: "tc-1",
                    content: {
                        type: "content",
                        content: { type: "image", mimeType: "image/png", data: png },
                    },
                },
            });
            if (single?.update.kind !== "tool_call_content_chunk") throw new Error("wrong kind");
            expect(single.update.text).toBeUndefined();
            expect(single.update.images).toEqual([{ base64: png, mimeType: "image/png" }]);

            const mixed = normalizeSessionUpdate({
                sessionId: "s1",
                update: {
                    sessionUpdate: "tool_call_content_chunk",
                    toolCallId: "tc-1",
                    content: [
                        { type: "content", content: { type: "text", text: "see" } },
                        {
                            type: "content",
                            content: { type: "image", mimeType: "image/png", data: png },
                        },
                    ],
                },
            });
            if (mixed?.update.kind !== "tool_call_content_chunk") throw new Error("wrong kind");
            expect(mixed.update.text).toBe("see");
            expect(mixed.update.images).toEqual([{ base64: png, mimeType: "image/png" }]);
        });

        test("images in agent messages keep their text form", () => {
            const parsed = normalizeSessionUpdate({
                sessionId: "s1",
                update: {
                    sessionUpdate: "agent_message_chunk",
                    content: { type: "image", mimeType: "image/png", data: png },
                },
            });
            if (parsed?.update.kind !== "agent_message_chunk") throw new Error("wrong kind");
            expect(parsed.update.text).toBe("[ACP image (image/png)]");
        });
    });
});

test("MCP HTTP capability covers both wire generations, snake case and absent capability", () => {
    expect(parseInitializeResult({ protocolVersion: 1, agentCapabilities: {} }).mcpHttp).toBe(
        false,
    );
    expect(
        parseInitializeResult({
            protocolVersion: 1,
            agentCapabilities: { mcp_capabilities: { http: true } },
        }).mcpHttp,
    ).toBe(true);
    expect(
        parseInitializeResult({ protocolVersion: 2, capabilities: { mcp: { http: true } } })
            .mcpHttp,
    ).toBe(true);
    expect(parseInitializeResult({ protocolVersion: 2, capabilities: {} }).mcpHttp).toBe(false);
});

describe("Antigravity proxied MCP", () => {
    const args = { html: "<!doctype html><h1>ok</h1>", title: "check", height: 120 };
    const wrapper = {
        toolCallId: "mcp-1",
        name: "call_mcp_tool",
        title: "MCP Tool html_render",
        kind: "execute",
        rawInput: { ServerName: "taskflow", ToolName: "html_render", Arguments: args },
    };
    const options = [
        { optionId: "agy_allow_once_42", kind: "allow_once" },
        { optionId: "deny", kind: "reject_once" },
    ];
    test("normalizes verified wrappers for transcript and permission with exact opaque choices", () => {
        const update = normalizeSessionUpdate(
            { sessionId: "s", update: { ...wrapper, sessionUpdate: "tool_call" } },
            { agentType: "antigravity" },
        );
        expect(update).toMatchObject({
            update: {
                toolCall: {
                    name: "taskflow/html_render",
                    kind: "other",
                    rawInput: args,
                    mcpTool: { server: "taskflow", tool: "html_render" },
                },
            },
        });
        const request = normalizePermissionRequest(
            { sessionId: "s", toolCall: wrapper, options },
            "r",
            undefined,
            { agentType: "antigravity" },
        );
        expect(request).toMatchObject({
            requestKind: "tool",
            toolKind: "other",
            toolName: "taskflow/html_render",
            hasExplicitCommand: false,
        });
        expect(request.optionIds.get("allow_once")).toBe("agy_allow_once_42");
    });
    test("does not trust command titles, foreign direct tools or mismatched wrapper titles", () => {
        for (const toolCall of [
            { ...wrapper, rawInput: { ...wrapper.rawInput, CommandLine: "echo hi" } },
            { ...wrapper, name: "other" },
            { ...wrapper, title: "MCP Tool other" },
        ]) {
            expect(
                normalizePermissionRequest({ toolCall, options }, "r", undefined, {
                    agentType: "antigravity",
                }).requestKind,
            ).toBe("command");
        }
        expect(normalizePermissionRequest({ toolCall: wrapper, options }, "r").requestKind).toBe(
            "command",
        );
    });
});
