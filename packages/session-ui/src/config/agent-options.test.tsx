import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MSG, type CodexModelsResponse, type SdkAgentType } from "@taskflow/shared";
import type { SdkTransport } from "../types";
import {
    buildComposerConfigOptions,
    buildPermissionConfigPatch,
    ensureConfigOptionPresent,
    fetchAgentModels,
    resolvePermissionFieldValue,
} from "./agent-options";
import { clearAgentModelsCache, useSdkComposerConfigOptions } from "./use-composer-config-options";

// @ts-expect-error react act env flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;

afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
    clearAgentModelsCache();
});

describe("buildComposerConfigOptions and permission helpers", () => {
    test("Claude maps manual to live 'default' permissionMode and labels xhigh as Extra High", () => {
        const opts = buildComposerConfigOptions("claude", []);
        expect(opts?.permissionField).toBe("permissionMode");
        expect(opts?.models?.map((m) => m.value)).toEqual(["fable", "opus", "sonnet", "haiku"]);
        expect(opts?.efforts?.find((e) => e.value === "xhigh")?.label).toBe("Extra High");
        expect(opts?.permissionModes?.[0]).toEqual({ value: "default", label: "Manual" });

        // Both live "default" and launch-style "manual" normalize to the single "default" option.
        expect(
            resolvePermissionFieldValue(
                { permissionMode: "default" },
                "permissionMode",
                opts?.permissionModes,
            ),
        ).toBe("default");
        expect(
            resolvePermissionFieldValue(
                { permissionMode: "manual" },
                "permissionMode",
                opts?.permissionModes,
            ),
        ).toBe("default");
        const rendered = ensureConfigOptionPresent(opts?.permissionModes, "default");
        expect(rendered.filter((o) => o.value === "default")).toHaveLength(1);
    });

    test("Antigravity uses mode field with 'default' for Manual and Plan option", () => {
        const opts = buildComposerConfigOptions("antigravity", [{ value: "m1", label: "Model 1" }]);
        expect(opts?.permissionField).toBe("mode");
        expect(opts?.permissionModes).toEqual([
            { value: "default", label: "Manual" },
            { value: "accept-edits", label: "Accept Edits" },
            { value: "auto", label: "Auto" },
            { value: "plan", label: "Plan" },
        ]);
        expect(buildPermissionConfigPatch("mode", "plan")).toEqual({ mode: "plan" });
    });

    test("OpenCode and Kimi expose permissionMode options alongside models", () => {
        const opencode = buildComposerConfigOptions("opencode", []);
        expect(opencode?.permissionField).toBe("permissionMode");
        expect(opencode?.permissionModes).toEqual([
            { value: "manual", label: "Manual" },
            { value: "auto", label: "Auto" },
        ]);

        const kimi = buildComposerConfigOptions("kimi", []);
        expect(kimi?.permissionField).toBe("permissionMode");
        expect(kimi?.permissionModes?.map((m) => m.value)).toEqual(["manual", "auto", "yolo"]);
    });

    test("Codex narrows reasoning efforts to the active model when discovered", async () => {
        const transport: SdkTransport = {
            sendRequest<TRes>(type: string): Promise<TRes> {
                expect(type).toBe(MSG.CODEX_MODELS);
                const res: CodexModelsResponse = {
                    account: { state: "signed-in", label: "user" },
                    models: [
                        {
                            id: "gpt-5",
                            model: "gpt-5",
                            displayName: "GPT-5",
                            description: "",
                            hidden: false,
                            defaultReasoningEffort: "medium",
                            supportedReasoningEfforts: [
                                { reasoningEffort: "low", description: "" },
                                { reasoningEffort: "xhigh", description: "" },
                            ],
                            inputModalities: ["text"],
                            isDefault: true,
                        },
                        {
                            id: "hidden-model",
                            model: "hidden-model",
                            displayName: "Hidden",
                            description: "",
                            hidden: true,
                            defaultReasoningEffort: "low",
                            supportedReasoningEfforts: [],
                            inputModalities: ["text"],
                            isDefault: false,
                        },
                    ],
                };
                return Promise.resolve(res as TRes);
            },
            subscribeEvents: () => () => {},
        };

        const fetched = await fetchAgentModels(transport, "codex", { projectId: "p1" });
        expect(fetched.ok).toBe(true);
        expect(fetched.models).toEqual([{ value: "gpt-5", label: "GPT-5" }]);

        const opts = buildComposerConfigOptions("codex", fetched.models, {
            currentModel: "gpt-5",
            effortsByModel: fetched.effortsByModel,
        });
        expect(opts?.permissionField).toBe("approvalPolicy");
        expect(opts?.efforts).toEqual([
            { value: "low", label: "Low" },
            { value: "xhigh", label: "Extra High" },
        ]);
    });
});

describe("useSdkComposerConfigOptions", () => {
    test("fetches dynamic models lazily on open and caches across re-renders", async () => {
        const calls: Array<{ type: string; payload: unknown }> = [];
        const transport: SdkTransport = {
            sendRequest<TRes>(type: string, payload: unknown): Promise<TRes> {
                calls.push({ type, payload });
                return Promise.resolve({
                    models: [{ id: "m-fast", displayName: "Fast Model" }],
                } as TRes);
            },
            subscribeEvents: () => () => {},
        };

        function Probe(props: { enabled: boolean; agentType: SdkAgentType }) {
            const result = useSdkComposerConfigOptions({
                backendId: "b1",
                transport,
                agentType: props.agentType,
                projectId: "p1",
                enabled: props.enabled,
            });
            return (
                <output data-testid="probe">
                    {JSON.stringify({
                        permissionCount: result.configOptions?.permissionModes?.length ?? 0,
                        models: result.configOptions?.models ?? [],
                        modelsLoading: result.modelsLoading,
                    })}
                </output>
            );
        }

        const container = document.createElement("div");
        document.body.appendChild(container);
        root = createRoot(container);

        const readProbe = (): {
            permissionCount: number;
            models: Array<{ value: string; label: string }>;
            modelsLoading: boolean;
        } => {
            const text = container.querySelector("[data-testid='probe']")?.textContent;
            if (!text) throw new Error("missing probe output");
            return JSON.parse(text) as {
                permissionCount: number;
                models: Array<{ value: string; label: string }>;
                modelsLoading: boolean;
            };
        };

        // Closed: permission & effort options exist immediately, no RPC fired.
        act(() => {
            root?.render(<Probe enabled={false} agentType="antigravity" />);
        });
        expect(calls).toEqual([]);
        expect(readProbe()).toEqual({
            permissionCount: 4,
            models: [],
            modelsLoading: false,
        });

        // Opened: fetches models once and populates options.
        await act(async () => {
            root?.render(<Probe enabled={true} agentType="antigravity" />);
            await Promise.resolve();
        });
        expect(calls).toEqual([{ type: MSG.ANTIGRAVITY_MODELS, payload: {} }]);
        expect(readProbe()).toEqual({
            permissionCount: 4,
            models: [{ value: "m-fast", label: "Fast Model" }],
            modelsLoading: false,
        });

        // Close and reopen: served from cache without another RPC.
        act(() => {
            root?.render(<Probe enabled={false} agentType="antigravity" />);
        });
        await act(async () => {
            root?.render(<Probe enabled={true} agentType="antigravity" />);
            await Promise.resolve();
        });
        expect(calls).toHaveLength(1);
    });
});
