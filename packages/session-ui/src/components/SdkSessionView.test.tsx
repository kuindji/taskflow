import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import {
    MSG,
    SDK_TRANSCRIPT_GENERATION,
    type SdkPendingApprovalRequest,
    type SdkSecretRequestItem,
    type SdkSessionHistoryPageResponse,
    type SdkSessionItemDetailResponse,
    type SdkSessionSnapshot,
    type SdkSessionSubscribeResponse,
    type SdkStreamEnvelope,
    type WsEvent,
} from "@taskflow/shared";
import { useSdkSessionStore } from "../store/sdk-session-store";
import type { SdkTransport } from "../types";
import { SdkSessionView } from "./SdkSessionView";

// @ts-expect-error react act env flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: (() => void)[] = [];

afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
    document.body.innerHTML = "";
    const state = useSdkSessionStore.getState();
    const backends = new Set(Object.values(state.sessions).map((s) => s.backendId));
    for (const backendId of backends) {
        state.clearBackend(backendId);
    }
});

function createFakeTransport(handler: (type: string, payload: unknown) => unknown) {
    const requests: Array<{ type: string; payload: unknown }> = [];
    const listeners = new Set<(event: WsEvent) => void>();

    const transport: SdkTransport = {
        async sendRequest<TRes>(type: string, payload: unknown): Promise<TRes> {
            requests.push({ type, payload });
            return (await handler(type, payload)) as TRes;
        },
        subscribeEvents(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };

    return {
        transport,
        requests,
        emit(type: string, payload: unknown) {
            for (const listener of [...listeners]) {
                listener({ type, payload });
            }
        },
    };
}

function makeEnvelope(
    sequence: number,
    event: SdkStreamEnvelope["event"],
    generation = "gen-1",
): SdkStreamEnvelope {
    return {
        sessionId: "sess-1",
        generation,
        sequence,
        timestamp: "2026-12-13T00:00:05.000Z",
        event,
    };
}

function makeBaseSnapshot(overrides?: Partial<SdkSessionSnapshot>): SdkSessionSnapshot {
    return {
        sessionId: "sess-1",
        generation: "gen-1",
        lastSequence: 2,
        status: "working",
        activeTurnId: "turn-1",
        turns: [
            {
                turnId: "turn-1",
                status: "running",
                startedAt: "2026-12-13T00:00:00.000Z",
            },
        ],
        items: [
            {
                id: "u-1",
                turnId: "turn-1",
                createdAt: "2026-12-13T00:00:01.000Z",
                kind: "user_message",
                text: "Check the build",
            },
            {
                id: "cmd-1",
                turnId: "turn-1",
                createdAt: "2026-12-13T00:00:02.000Z",
                kind: "command_execution",
                command: "bun test",
                status: "running",
                output: "Running...",
                outputTruncated: true,
            },
        ],
        pendingRequests: [],
        hasMoreHistory: true,
        historyCursor: "1",
        config: {
            model: "claude-opus-4-6",
            effort: "high",
            permissionMode: "acceptEdits",
        },
        ...overrides,
    };
}

async function flushMicrotasks() {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
    });
}

/** Work groups start folded; open the one whose header mentions `title`. */
async function openSessionOptions(container: HTMLElement): Promise<void> {
    const button = container.querySelector<HTMLButtonElement>(
        "button[aria-label^='Session options']",
    );
    if (!button) throw new Error("no session options button");
    await act(async () => {
        button.click();
        await Promise.resolve();
    });
}

function expandWorkLog(container: HTMLElement, title: string): void {
    const header = Array.from(container.querySelectorAll("button")).find((b) =>
        b.textContent?.includes(title),
    );
    if (header?.getAttribute("aria-expanded") === "false") {
        act(() => {
            header.click();
        });
    }
}

describe("SdkSessionView", () => {
    test("renders snapshot, streams deltas, collapses work log on assistant reply, loads older history, paginates item detail, handles SDK_SESSION_RESYNC, and updates config", async () => {
        let subscribeCalls = 0;
        const fake = createFakeTransport((type, payload) => {
            if (type === MSG.SDK_SESSION_SUBSCRIBE) {
                subscribeCalls += 1;
                if (subscribeCalls === 1) {
                    return {
                        kind: "snapshot",
                        snapshot: makeBaseSnapshot(),
                    } satisfies SdkSessionSubscribeResponse;
                }
                return {
                    kind: "snapshot",
                    snapshot: makeBaseSnapshot({
                        lastSequence: 10,
                        status: "idle",
                        activeTurnId: null,
                        items: [
                            {
                                id: "a-resync",
                                turnId: "turn-1",
                                createdAt: "2026-12-13T00:01:00.000Z",
                                kind: "assistant_message",
                                text: "Recovered after resync",
                                streaming: false,
                            },
                        ],
                    }),
                } satisfies SdkSessionSubscribeResponse;
            }
            if (type === MSG.SDK_SESSION_HISTORY_PAGE) {
                return {
                    items: [
                        {
                            id: "u-0",
                            turnId: "turn-0",
                            createdAt: "2026-12-13T00:00:00.000Z",
                            kind: "user_message",
                            text: "Earlier prompt from history",
                        },
                    ],
                    nextCursor: null,
                    hasMore: false,
                } satisfies SdkSessionHistoryPageResponse;
            }
            if (type === MSG.SDK_SESSION_ITEM_DETAIL) {
                const req = payload as { offset?: number };
                if ((req.offset ?? 0) === 0) {
                    return {
                        chunk: "FULL-PART-1-",
                        nextOffset: 12,
                        totalBytes: 23,
                    } satisfies SdkSessionItemDetailResponse;
                }
                return {
                    chunk: "FULL-PART-2",
                    nextOffset: null,
                    totalBytes: 23,
                } satisfies SdkSessionItemDetailResponse;
            }
            return { success: true };
        });

        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);

        await act(async () => {
            root.render(
                <SdkSessionView
                    backendId="local"
                    sessionId="sess-1"
                    transport={fake.transport}
                    agentType="claude"
                    forceStopDelayMs={15}
                    configOptions={{
                        models: [
                            { value: "claude-opus-4-6", label: "Opus 4.6" },
                            { value: "claude-sonnet-4-6", label: "Sonnet 4.6" },
                        ],
                        efforts: [
                            { value: "medium", label: "Medium" },
                            { value: "high", label: "High" },
                        ],
                        permissionModes: [
                            { value: "manual", label: "Manual" },
                            { value: "acceptEdits", label: "Accept Edits" },
                        ],
                    }}
                />,
            );
        });
        cleanups.push(() => {
            act(() => root.unmount());
            container.remove();
        });
        await flushMicrotasks();

        // 1. Initial snapshot rendered; the folded WorkLog shows only the live status.
        expect(container.textContent).toContain("Check the build");
        expect(container.textContent).toContain("Working · 1 step");
        expect(container.textContent).toContain("Running command");
        expect(container.textContent).not.toContain("bun test");
        expandWorkLog(container, "Working · 1 step");
        expect(container.textContent).toContain("bun test");

        // Expand running command card: full output load is deferred until the command settles.
        const cmdToggle = Array.from(container.querySelectorAll("[role='button']")).find((el) =>
            el.textContent?.includes("bun test"),
        );
        act(() => {
            cmdToggle?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        expect(container.textContent).toContain("full output available once finished");
        expect(container.textContent).not.toContain("Load full output");

        // 2. Load older history page.
        const loadOlderBtn = Array.from(container.querySelectorAll("button")).find(
            (b) => b.textContent?.trim() === "Load older messages",
        );
        expect(loadOlderBtn).toBeDefined();
        await act(async () => {
            loadOlderBtn?.click();
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(container.textContent).toContain("Earlier prompt from history");
        expect(
            Array.from(container.querySelectorAll("button")).find(
                (b) => b.textContent?.trim() === "Load older messages",
            ),
        ).toBeUndefined();

        // 3. Complete command (still truncated) -> Load full output is now available and paginates chunks.
        act(() => {
            fake.emit(
                MSG.SDK_SESSION_EVENT,
                makeEnvelope(3, {
                    type: "item.upsert",
                    item: {
                        id: "cmd-1",
                        turnId: "turn-1",
                        createdAt: "2026-12-13T00:00:02.000Z",
                        kind: "command_execution",
                        command: "bun test",
                        status: "completed",
                        output: "truncated-preview",
                        outputTruncated: true,
                        exitCode: 0,
                    },
                }),
            );
        });
        expect(container.textContent).toContain("Load full output");

        const loadFullBtn = Array.from(container.querySelectorAll("button")).find(
            (b) => b.textContent?.trim() === "Load full output",
        );
        await act(async () => {
            loadFullBtn?.click();
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(container.textContent).toContain("FULL-PART-1-FULL-PART-2");
        expect(container.textContent).not.toContain("Load full output");

        // 4. Stream assistant response -> WorkLog auto-collapses.
        act(() => {
            fake.emit(
                MSG.SDK_SESSION_EVENT,
                makeEnvelope(4, {
                    type: "item.upsert",
                    item: {
                        id: "a-1",
                        turnId: "turn-1",
                        createdAt: "2026-12-13T00:00:03.000Z",
                        kind: "assistant_message",
                        text: "All tests ",
                        streaming: true,
                    },
                }),
            );
            fake.emit(
                MSG.SDK_SESSION_EVENT,
                makeEnvelope(5, {
                    type: "item.delta",
                    turnId: "turn-1",
                    itemId: "a-1",
                    field: "text",
                    delta: "passed!",
                }),
            );
        });

        expect(container.textContent).toContain("All tests passed!");
        expect(container.textContent).toContain("Worked through 1 step");
        // Opened by hand above, so it stays open after the reply.
        const workLogBtn = Array.from(container.querySelectorAll("button")).find((b) =>
            b.textContent?.includes("Worked through 1 step"),
        );
        expect(workLogBtn?.getAttribute("aria-expanded")).toBe("true");

        // 4. Composer setConfig selector (behind the session-options button) sends MSG.SDK_SESSION_SET_CONFIG.
        expect(document.querySelector("[role='radiogroup'][aria-label='Model']")).toBeNull();
        await openSessionOptions(container);
        const modelGroup = document.querySelector<HTMLElement>(
            "[role='radiogroup'][aria-label='Model']",
        );
        expect(modelGroup).toBeTruthy();
        const sonnetRadio = Array.from(
            modelGroup?.querySelectorAll<HTMLButtonElement>("[role='radio']") ?? [],
        ).find((el) => el.textContent?.includes("Sonnet 4.6"));
        expect(sonnetRadio).toBeTruthy();
        await act(async () => {
            sonnetRadio?.click();
            await Promise.resolve();
        });
        expect(fake.requests.find((r) => r.type === MSG.SDK_SESSION_SET_CONFIG)?.payload).toEqual({
            sessionId: "sess-1",
            model: "claude-sonnet-4-6",
        });

        // 5. Interrupt -> Force Stop escalation after delay.
        const interruptBtn = container.querySelector<HTMLButtonElement>(
            "button[aria-label='Interrupt']",
        );
        expect(interruptBtn).toBeTruthy();
        act(() => {
            interruptBtn?.click();
        });
        expect(fake.requests.find((r) => r.type === MSG.SDK_SESSION_INTERRUPT)?.payload).toEqual({
            sessionId: "sess-1",
            force: false,
        });

        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 25));
        });
        const forceStopBtn = container.querySelector<HTMLButtonElement>(
            "button[aria-label='Force Stop']",
        );
        expect(forceStopBtn).toBeTruthy();
        act(() => {
            forceStopBtn?.click();
        });
        const interruptReqs = fake.requests.filter((r) => r.type === MSG.SDK_SESSION_INTERRUPT);
        expect(interruptReqs[1]?.payload).toEqual({ sessionId: "sess-1", force: true });

        // 6. Server emits SDK_SESSION_RESYNC -> refreshes full snapshot cleanly.
        await act(async () => {
            fake.emit(MSG.SDK_SESSION_RESYNC, { sessionIds: ["sess-1"] });
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(subscribeCalls).toBe(2);
        expect(container.textContent).toContain("Recovered after resync");
    });

    test("sanitizes unsafe markdown links, parses path:line:col & Windows paths, handles empty truncated previews, and keeps historical approved plans from stealing dock approvals", async () => {
        const openedFiles: Array<{ path: string; line?: number }> = [];
        const fake = createFakeTransport((type) => {
            if (type === MSG.SDK_SESSION_SUBSCRIBE) {
                return {
                    kind: "snapshot",
                    snapshot: makeBaseSnapshot({
                        status: "attention",
                        activeTurnId: "turn-2",
                        hasMoreHistory: false,
                        historyCursor: undefined,
                        items: [
                            {
                                id: "a-links",
                                turnId: "turn-1",
                                createdAt: "2026-12-13T00:00:01.000Z",
                                kind: "assistant_message",
                                text: "Check [bad](javascript:alert(1)), [proto](//evil.example/x), [loc](src/app.ts:42:10), [win](C:/repo/main.ts:12), and [ext](https://example.com).",
                                streaming: false,
                                phase: "final_answer",
                            },
                            {
                                id: "cmd-empty-trunc",
                                turnId: "turn-1",
                                createdAt: "2026-12-13T00:00:02.000Z",
                                kind: "command_execution",
                                command: "giant-cmd",
                                status: "completed",
                                output: "",
                                outputTruncated: true,
                                exitCode: 0,
                            },
                            {
                                id: "plan-old",
                                turnId: "turn-1",
                                createdAt: "2026-12-13T00:00:03.000Z",
                                kind: "proposed_plan",
                                markdown: "# Old Approved Plan\n\nAlready done.",
                                streaming: false,
                                status: "approved",
                            },
                        ],
                        pendingRequests: [
                            {
                                requestId: "req-plan-turn2",
                                sessionId: "sess-1",
                                turnId: "turn-2",
                                kind: "approval",
                                requestKind: "plan",
                                title: "Approve Turn 2 plan",
                                createdAt: "2026-12-13T00:00:04.000Z",
                                options: ["allow_once", "deny"],
                            },
                        ],
                    }),
                } satisfies SdkSessionSubscribeResponse;
            }
            if (type === MSG.SDK_SESSION_PROMPT) {
                return Promise.reject(new Error("Session busy"));
            }
            return { success: true };
        });

        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);

        await act(async () => {
            root.render(
                <SdkSessionView
                    backendId="local"
                    sessionId="sess-1"
                    transport={fake.transport}
                    callbacks={{
                        onOpenFile: (path, line) => openedFiles.push({ path, line }),
                    }}
                />,
            );
        });
        cleanups.push(() => {
            act(() => root.unmount());
            container.remove();
        });
        await flushMicrotasks();

        // Unsafe javascript: and protocol-relative // links do not render as <a>.
        const anchors = Array.from(container.querySelectorAll("a"));
        expect(anchors.map((a) => a.textContent)).toEqual(["loc", "win", "ext"]);
        const locLink = anchors.find((a) => a.textContent === "loc");
        const winLink = anchors.find((a) => a.textContent === "win");
        act(() => {
            locLink?.click();
            winLink?.click();
        });
        expect(openedFiles).toEqual([
            { path: "src/app.ts", line: 42 },
            { path: "C:/repo/main.ts", line: 12 },
        ]);

        // Historical approved plan does NOT steal Turn 2's plan approval from the dock.
        const dock = container.querySelector("[data-testid='sdk-pending-requests-dock']");
        expect(dock?.textContent).toContain("Approve Turn 2 plan");

        // Empty truncated command still exposes Load full output when expanded.
        const workLogBtn = Array.from(container.querySelectorAll("button")).find((b) =>
            b.textContent?.includes("Worked through 1 step"),
        );
        act(() => {
            workLogBtn?.click();
        });
        const cmdToggle = Array.from(container.querySelectorAll("[role='button']")).find((el) =>
            el.textContent?.includes("giant-cmd"),
        );
        act(() => {
            cmdToggle?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        expect(container.textContent).toContain("Load full output");

        // Failed prompt shows error banner, preserves draft text, and does not cause unhandled rejection.
        const textarea = container.querySelector<HTMLTextAreaElement>(
            "textarea[aria-label='Prompt input']",
        );
        act(() => {
            if (!textarea) return;
            const setter = Object.getOwnPropertyDescriptor(
                window.HTMLTextAreaElement.prototype,
                "value",
            )?.set;
            setter?.call(textarea, "Keep my draft");
            textarea.dispatchEvent(new Event("input", { bubbles: true }));
        });
        const sendBtn = container.querySelector<HTMLButtonElement>(
            "button[aria-label='Queue message']",
        );
        await act(async () => {
            sendBtn?.click();
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(container.textContent).toContain("Session busy");
        expect(textarea?.value).toBe("Keep my draft");
    });

    test("keeps unmatched cross-turn plan approvals in dock, renders failed-turn errors from snapshot.turns, preserves Windows search paths, and allows selecting first unset config option", async () => {
        const openedFiles: Array<{ path: string; line?: number }> = [];
        const fake = createFakeTransport((type) => {
            if (type === MSG.SDK_SESSION_SUBSCRIBE) {
                return {
                    kind: "snapshot",
                    snapshot: makeBaseSnapshot({
                        status: "error",
                        activeTurnId: null,
                        hasMoreHistory: false,
                        historyCursor: undefined,
                        config: {},
                        turns: [
                            {
                                turnId: "turn-1",
                                status: "failed",
                                startedAt: "2026-12-13T00:00:00.000Z",
                                finishedAt: "2026-12-13T00:00:05.000Z",
                                error: "Rate limit exceeded on provider",
                            },
                        ],
                        items: [
                            {
                                id: "plan-turn1",
                                turnId: "turn-1",
                                createdAt: "2026-12-13T00:00:01.000Z",
                                kind: "proposed_plan",
                                markdown: "# Turn 1 Plan\n\nOld turn plan.",
                                streaming: false,
                                status: "proposed",
                            },
                            {
                                id: "search-win",
                                turnId: "turn-1",
                                createdAt: "2026-12-13T00:00:02.000Z",
                                kind: "file_search",
                                query: "foo",
                                matches: [],
                                totalMatches: 2,
                                status: "completed",
                            },
                        ],
                        pendingRequests: [
                            {
                                requestId: "req-plan-turn2",
                                sessionId: "sess-1",
                                turnId: "turn-2",
                                kind: "approval",
                                requestKind: "plan",
                                title: "Approve Turn 2 plan",
                                createdAt: "2026-12-13T00:00:04.000Z",
                                options: ["allow_once", "deny"],
                            },
                        ],
                    }),
                } satisfies SdkSessionSubscribeResponse;
            }
            if (type === MSG.SDK_SESSION_ITEM_DETAIL) {
                return {
                    chunk: "C:\\repo\\foo.ts\nC:\\repo\\bar.ts:15:const x = 1",
                    nextOffset: null,
                    totalBytes: 42,
                } satisfies SdkSessionItemDetailResponse;
            }
            return { success: true };
        });

        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);

        await act(async () => {
            root.render(
                <SdkSessionView
                    backendId="local"
                    sessionId="sess-1"
                    transport={fake.transport}
                    callbacks={{
                        onOpenFile: (path, line) => openedFiles.push({ path, line }),
                    }}
                    configOptions={{
                        efforts: [
                            { value: "medium", label: "Medium" },
                            { value: "high", label: "High" },
                        ],
                    }}
                />,
            );
        });
        cleanups.push(() => {
            act(() => root.unmount());
            container.remove();
        });
        await flushMicrotasks();

        // 1. Cross-turn still-proposed plan from turn-1 must NOT steal turn-2's plan approval from dock.
        const dock = container.querySelector("[data-testid='sdk-pending-requests-dock']");
        expect(dock?.textContent).toContain("Approve Turn 2 plan");

        // 2. Failed turn error from snapshot.turns renders in alert banner even without an error item.
        const errBanner = container.querySelector("[data-testid='sdk-session-error']");
        expect(errBanner?.textContent).toContain("Rate limit exceeded on provider");

        // 3. Unset effort starts unselected and selecting the first option ("medium") fires setConfig.
        await openSessionOptions(container);
        const effortGroup = document.querySelector<HTMLElement>(
            "[role='radiogroup'][aria-label='Effort']",
        );
        expect(effortGroup?.querySelector("[role='radio'][aria-checked='true']")).toBeNull();
        const mediumRadio = Array.from(
            effortGroup?.querySelectorAll<HTMLButtonElement>("[role='radio']") ?? [],
        ).find((el) => el.textContent?.trim() === "Medium");
        expect(mediumRadio).toBeTruthy();
        await act(async () => {
            mediumRadio?.click();
            await Promise.resolve();
        });
        expect(fake.requests.find((r) => r.type === MSG.SDK_SESSION_SET_CONFIG)?.payload).toEqual({
            sessionId: "sess-1",
            effort: "medium",
        });

        // 4. Windows paths in recovered search detail remain drive-qualified and clickable.
        const workLogBtn = Array.from(container.querySelectorAll("button")).find((b) =>
            b.textContent?.includes("Worked through 1 step"),
        );
        act(() => {
            workLogBtn?.click();
        });
        const searchToggle = Array.from(container.querySelectorAll("[role='button']")).find((el) =>
            el.textContent?.includes("foo"),
        );
        act(() => {
            searchToggle?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        const loadFullBtn = Array.from(container.querySelectorAll("button")).find(
            (b) => b.textContent?.trim() === "Load full output",
        );
        await act(async () => {
            loadFullBtn?.click();
            await Promise.resolve();
            await Promise.resolve();
        });

        const winPathBtn = Array.from(container.querySelectorAll("button")).find(
            (b) => b.textContent?.trim() === "C:\\repo\\foo.ts",
        );
        expect(winPathBtn).toBeDefined();
        act(() => {
            winPathBtn?.click();
        });
        expect(openedFiles).toContainEqual({ path: "C:\\repo\\foo.ts", line: undefined });
    });

    test("links same-turn plan approvals strictly by planItemId, preserves composer draft across resync error + retry, and parses OpenCode grouped grep output", async () => {
        let subscribeCalls = 0;
        const openedFiles: Array<{ path: string; line?: number }> = [];
        const fake = createFakeTransport((type) => {
            if (type === MSG.SDK_SESSION_SUBSCRIBE) {
                subscribeCalls += 1;
                if (subscribeCalls === 2) {
                    return Promise.reject(new Error("Temporary disconnect"));
                }
                return {
                    kind: "snapshot",
                    snapshot: makeBaseSnapshot({
                        status: "attention",
                        activeTurnId: "turn-1",
                        hasMoreHistory: false,
                        historyCursor: undefined,
                        items: [
                            {
                                id: "plan-a",
                                turnId: "turn-1",
                                createdAt: "2026-12-13T00:00:01.000Z",
                                kind: "proposed_plan",
                                markdown: "# Plan A\n\nFirst proposal.",
                                streaming: false,
                                status: "proposed",
                            },
                            {
                                id: "plan-b",
                                turnId: "turn-1",
                                createdAt: "2026-12-13T00:00:02.000Z",
                                kind: "proposed_plan",
                                markdown: "# Plan B\n\nSecond proposal.",
                                streaming: false,
                                status: "proposed",
                            },
                            {
                                id: "search-grouped",
                                turnId: "turn-1",
                                createdAt: "2026-12-13T00:00:03.000Z",
                                kind: "file_search",
                                query: "needle",
                                matches: [],
                                totalMatches: 2,
                                status: "completed",
                            },
                        ],
                        pendingRequests: [
                            {
                                requestId: "req-plan-a",
                                sessionId: "sess-1",
                                turnId: "turn-1",
                                kind: "approval",
                                requestKind: "plan",
                                title: "Approve Plan A",
                                planItemId: "plan-a",
                                createdAt: "2026-12-13T00:00:04.000Z",
                                options: ["allow_once", "deny"],
                            },
                            {
                                requestId: "req-plan-unlinked",
                                sessionId: "sess-1",
                                turnId: "turn-1",
                                kind: "approval",
                                requestKind: "plan",
                                title: "Unlinked Plan Approval",
                                createdAt: "2026-12-13T00:00:05.000Z",
                                options: ["allow_once", "deny"],
                            },
                        ],
                    }),
                } satisfies SdkSessionSubscribeResponse;
            }
            if (type === MSG.SDK_SESSION_ITEM_DETAIL) {
                return {
                    chunk: "Found 2 matches\nsrc/grouped.ts:\n  Line 10: const needle = 1;\n  Line 20: return needle;",
                    nextOffset: null,
                    totalBytes: 80,
                } satisfies SdkSessionItemDetailResponse;
            }
            return { success: true };
        });

        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);

        await act(async () => {
            root.render(
                <SdkSessionView
                    backendId="local"
                    sessionId="sess-1"
                    transport={fake.transport}
                    callbacks={{
                        onOpenFile: (path, line) => openedFiles.push({ path, line }),
                    }}
                />,
            );
        });
        cleanups.push(() => {
            act(() => root.unmount());
            container.remove();
        });
        await flushMicrotasks();

        // 1. Plan A receives req-plan-a (by planItemId); Plan B does NOT receive req-plan-unlinked; unlinked stays in dock.
        const planASection = container.querySelector("section[aria-label='Plan A']");
        const planBSection = container.querySelector("section[aria-label='Plan B']");
        const dock = container.querySelector("[data-testid='sdk-pending-requests-dock']");
        expect(planASection?.textContent).toContain("Approve & implement");
        expect(planBSection?.textContent).not.toContain("Approve & implement");
        expect(dock?.textContent).toContain("Unlinked Plan Approval");

        // 2. OpenCode grouped grep output parses cleanly with file path and clickable line numbers.
        expandWorkLog(container, "Working · 1 step");
        const searchToggle = Array.from(container.querySelectorAll("[role='button']")).find((el) =>
            el.textContent?.includes("needle"),
        );
        act(() => {
            searchToggle?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        const loadFullBtn = Array.from(container.querySelectorAll("button")).find(
            (b) => b.textContent?.trim() === "Load full output",
        );
        await act(async () => {
            loadFullBtn?.click();
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(container.textContent).toContain("src/grouped.ts");
        const line20Btn = Array.from(container.querySelectorAll("button")).find(
            (b) => b.textContent?.trim() === "20",
        );
        expect(line20Btn).toBeDefined();
        act(() => {
            line20Btn?.click();
        });
        expect(openedFiles).toContainEqual({ path: "src/grouped.ts", line: 20 });

        // 3. Unsent composer draft survives resync failure (error screen) + Retry.
        const textarea = container.querySelector<HTMLTextAreaElement>(
            "textarea[aria-label='Prompt input']",
        );
        act(() => {
            if (!textarea) return;
            const setter = Object.getOwnPropertyDescriptor(
                window.HTMLTextAreaElement.prototype,
                "value",
            )?.set;
            setter?.call(textarea, "Unsent draft before disconnect");
            textarea.dispatchEvent(new Event("input", { bubbles: true }));
        });

        await act(async () => {
            fake.emit(MSG.SDK_SESSION_RESYNC, { sessionIds: ["sess-1"] });
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(container.textContent).toContain("Failed to connect to session");

        const retryBtn = Array.from(container.querySelectorAll("button")).find(
            (b) => b.textContent?.trim() === "Retry",
        );
        await act(async () => {
            retryBtn?.click();
            await Promise.resolve();
            await Promise.resolve();
        });
        const recoveredTextarea = container.querySelector<HTMLTextAreaElement>(
            "textarea[aria-label='Prompt input']",
        );
        expect(recoveredTextarea?.value).toBe("Unsent draft before disconnect");
    });

    test("preserves newer draft after remount when earlier prompt RPC resolves and exposes full search output when match preview is clipped", async () => {
        let resolvePrompt!: () => void;
        const fake = createFakeTransport((type) => {
            if (type === MSG.SDK_SESSION_SUBSCRIBE) {
                return {
                    kind: "snapshot",
                    snapshot: makeBaseSnapshot({
                        status: "idle",
                        activeTurnId: null,
                        hasMoreHistory: false,
                        historyCursor: undefined,
                        items: [
                            {
                                id: "search-clipped",
                                turnId: "turn-1",
                                createdAt: "2026-12-13T00:00:01.000Z",
                                kind: "file_search",
                                query: "longline",
                                matches: [
                                    {
                                        path: "src/long.ts",
                                        line: 7,
                                        preview: "clipped preview...",
                                    },
                                ],
                                totalMatches: 1,
                                outputTruncated: true,
                                status: "completed",
                            },
                        ],
                    }),
                } satisfies SdkSessionSubscribeResponse;
            }
            if (type === MSG.SDK_SESSION_PROMPT) {
                return new Promise<void>((res) => {
                    resolvePrompt = res;
                });
            }
            return { success: true };
        });

        const container = document.createElement("div");
        document.body.appendChild(container);
        let root = createRoot(container);

        await act(async () => {
            root.render(
                <SdkSessionView backendId="local" sessionId="sess-1" transport={fake.transport} />,
            );
        });
        await flushMicrotasks();

        // Clipped preview with totalMatches === matches.length still exposes Load full output.
        const workLogBtn = Array.from(container.querySelectorAll("button")).find((b) =>
            b.textContent?.includes("Worked through 1 step"),
        );
        act(() => {
            workLogBtn?.click();
        });
        const searchToggle = Array.from(container.querySelectorAll("[role='button']")).find((el) =>
            el.textContent?.includes("longline"),
        );
        act(() => {
            searchToggle?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        expect(container.textContent).toContain("Load full output");

        // Submit first prompt, unmount + remount before it resolves, type newer draft, then resolve first prompt.
        const setTextarea = (el: HTMLTextAreaElement, value: string) => {
            const setter = Object.getOwnPropertyDescriptor(
                window.HTMLTextAreaElement.prototype,
                "value",
            )?.set;
            setter?.call(el, value);
            el.dispatchEvent(new Event("input", { bubbles: true }));
        };

        const textarea1 = container.querySelector<HTMLTextAreaElement>(
            "textarea[aria-label='Prompt input']",
        );
        act(() => {
            if (textarea1) setTextarea(textarea1, "First message");
        });
        const sendBtn1 = container.querySelector<HTMLButtonElement>("button[aria-label='Send']");
        act(() => {
            sendBtn1?.click();
        });

        // Unmount and remount while first prompt RPC is still pending.
        act(() => root.unmount());
        root = createRoot(container);
        await act(async () => {
            root.render(
                <SdkSessionView backendId="local" sessionId="sess-1" transport={fake.transport} />,
            );
        });
        cleanups.push(() => {
            act(() => root.unmount());
            container.remove();
        });
        await flushMicrotasks();

        const textarea2 = container.querySelector<HTMLTextAreaElement>(
            "textarea[aria-label='Prompt input']",
        );
        act(() => {
            if (textarea2) setTextarea(textarea2, "Newer draft after remount");
        });

        await act(async () => {
            resolvePrompt();
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(textarea2?.value).toBe("Newer draft after remount");
    });

    test("typing on while a message goes out leaves only the new words", async () => {
        let resolvePrompt!: () => void;
        const fake = createFakeTransport((type) => {
            if (type === MSG.SDK_SESSION_SUBSCRIBE) {
                return {
                    kind: "snapshot",
                    snapshot: makeBaseSnapshot({ status: "idle", activeTurnId: null, items: [] }),
                } satisfies SdkSessionSubscribeResponse;
            }
            if (type === MSG.SDK_SESSION_PROMPT) {
                return new Promise<void>((res) => {
                    resolvePrompt = res;
                });
            }
            return { success: true };
        });
        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        cleanups.push(() => {
            act(() => root.unmount());
            container.remove();
        });
        await act(async () => {
            root.render(
                <SdkSessionView backendId="local" sessionId="sess-1" transport={fake.transport} />,
            );
        });
        await flushMicrotasks();

        const setDraft = (value: string) =>
            act(() => useSdkSessionStore.getState().setDraft("local:sess-1", value));
        setDraft(" First message");
        act(() => {
            container.querySelector<HTMLButtonElement>("button[aria-label='Send']")?.click();
        });
        setDraft(" First message and more");
        await act(async () => {
            resolvePrompt();
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(useSdkSessionStore.getState().draftsBySession["local:sess-1"]).toBe("and more");
    });

    test("streams live file_search deltas and removes line-clamp after loading full output", async () => {
        const fake = createFakeTransport((type) => {
            if (type === MSG.SDK_SESSION_SUBSCRIBE) {
                return {
                    kind: "snapshot",
                    snapshot: makeBaseSnapshot({
                        lastSequence: 1,
                        status: "working",
                        activeTurnId: "turn-1",
                        hasMoreHistory: false,
                        historyCursor: undefined,
                        items: [
                            {
                                id: "search-live",
                                turnId: "turn-1",
                                createdAt: "2026-12-13T00:00:01.000Z",
                                kind: "file_search",
                                query: "token",
                                status: "running",
                            },
                        ],
                    }),
                } satisfies SdkSessionSubscribeResponse;
            }
            if (type === MSG.SDK_SESSION_ITEM_DETAIL) {
                return {
                    chunk: "src/live.ts:12:very long full line content without clamp",
                    nextOffset: null,
                    totalBytes: 56,
                } satisfies SdkSessionItemDetailResponse;
            }
            return { success: true };
        });

        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);

        await act(async () => {
            root.render(
                <SdkSessionView backendId="local" sessionId="sess-1" transport={fake.transport} />,
            );
        });
        cleanups.push(() => {
            act(() => root.unmount());
            container.remove();
        });
        await flushMicrotasks();

        expandWorkLog(container, "Working · 1 step");
        const searchToggle = Array.from(container.querySelectorAll("[role='button']")).find((el) =>
            el.textContent?.includes("token"),
        );
        act(() => {
            searchToggle?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        expect(container.textContent).toContain("Searching…");

        act(() => {
            fake.emit(
                MSG.SDK_SESSION_EVENT,
                makeEnvelope(2, {
                    type: "item.delta",
                    turnId: "turn-1",
                    itemId: "search-live",
                    field: "output",
                    delta: "src/live.ts:12:streamed match\n",
                }),
            );
        });
        expect(container.textContent).toContain("src/live.ts");
        expect(container.textContent).toContain("streamed match");

        act(() => {
            fake.emit(
                MSG.SDK_SESSION_EVENT,
                makeEnvelope(3, {
                    type: "item.upsert",
                    item: {
                        id: "search-live",
                        turnId: "turn-1",
                        createdAt: "2026-12-13T00:00:01.000Z",
                        kind: "file_search",
                        query: "token",
                        matches: [{ path: "src/live.ts", line: 12, preview: "clipped..." }],
                        totalMatches: 1,
                        outputTruncated: true,
                        status: "completed",
                    },
                }),
            );
        });
        const loadFullBtn = Array.from(container.querySelectorAll("button")).find(
            (b) => b.textContent?.trim() === "Load full output",
        );
        await act(async () => {
            loadFullBtn?.click();
            await Promise.resolve();
            await Promise.resolve();
        });
        const matchSpan = Array.from(container.querySelectorAll("span")).find((el) =>
            el.textContent?.includes("very long full line content without clamp"),
        );
        expect(matchSpan).toBeDefined();
        expect(matchSpan?.className).not.toContain("line-clamp-3");
    });
});

describe("SdkSessionView media", () => {
    test("an assistant message's file image mints through the view's transport", async () => {
        const fake = createFakeTransport((type) => {
            if (type === MSG.SDK_SESSION_SUBSCRIBE) {
                return {
                    kind: "snapshot",
                    snapshot: makeBaseSnapshot({
                        status: "idle",
                        activeTurnId: null,
                        hasMoreHistory: false,
                        historyCursor: undefined,
                        items: [
                            {
                                id: "a-img",
                                turnId: "turn-1",
                                createdAt: "2026-12-13T00:00:01.000Z",
                                kind: "assistant_message",
                                text: "Here: ![](/tmp/a.png)",
                                streaming: false,
                            },
                        ],
                    }),
                } satisfies SdkSessionSubscribeResponse;
            }
            if (type === MSG.MEDIA_URL_CREATE) {
                return {
                    url: "/api/media/t1/a.png",
                    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
                };
            }
            return { success: true };
        });
        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        await act(async () => {
            root.render(
                <SdkSessionView
                    backendId="local"
                    sessionId="sess-1"
                    transport={fake.transport}
                    media={{
                        origin: "http://127.0.0.1:4000",
                        readSupported: true,
                        attachmentsSupported: false,
                        htmlRenderSupported: false,
                    }}
                />,
            );
        });
        cleanups.push(() => {
            act(() => root.unmount());
            container.remove();
        });
        await flushMicrotasks();

        const mints = fake.requests.filter((r) => r.type === MSG.MEDIA_URL_CREATE);
        expect(mints.map((r) => r.payload)).toEqual([
            { sessionId: "sess-1", resource: { kind: "file", path: "/tmp/a.png" } },
        ]);
        expect(container.querySelector("img")?.getAttribute("src")).toBe(
            "http://127.0.0.1:4000/api/media/t1/a.png",
        );
    });
});

describe("SdkSessionView image attachments", () => {
    async function renderView(imageInput: boolean) {
        const fake = createFakeTransport((type) => {
            if (type === MSG.SDK_SESSION_SUBSCRIBE) {
                return {
                    kind: "snapshot",
                    snapshot: makeBaseSnapshot({
                        status: "idle",
                        activeTurnId: null,
                        hasMoreHistory: false,
                        historyCursor: undefined,
                        items: [],
                        ...(imageInput ? { imageInput: true } : {}),
                    }),
                } satisfies SdkSessionSubscribeResponse;
            }
            if (type === MSG.ATTACHMENT_UPLOAD_CREATE) {
                return {
                    attachmentId: "pending-1",
                    url: "/api/media/upload/tok",
                    expiresAt: new Date(Date.now() + 60_000).toISOString(),
                };
            }
            return { success: true };
        });
        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        await act(async () => {
            root.render(
                <SdkSessionView
                    backendId="local"
                    sessionId="sess-1"
                    transport={fake.transport}
                    media={{
                        origin: "http://127.0.0.1:4000",
                        readSupported: true,
                        attachmentsSupported: true,
                        htmlRenderSupported: false,
                    }}
                />,
            );
        });
        cleanups.push(() => {
            act(() => root.unmount());
            container.remove();
        });
        await flushMicrotasks();
        return { fake, container };
    }

    test("the tile is the first thing in the pane, so the chat is painted over it", async () => {
        const { container } = await renderView(false);
        const tiles = container.querySelectorAll("[data-sdk-chat-tile]");
        expect(tiles).toHaveLength(1);
        expect(tiles[0].getAttribute("aria-hidden")).toBe("true");
        const pane = container.querySelector("[data-sdk-chat-pane]");
        expect(pane?.firstElementChild).toBe(tiles[0]);
    });

    test("an image pasted into the pane uploads by POST and is sent with the prompt", async () => {
        const posts: Array<{ url: string; init: RequestInit | undefined }> = [];
        const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (
            input: string | URL | Request,
            init?: RequestInit,
        ) => {
            posts.push({ url: input instanceof Request ? input.url : input.toString(), init });
            return new Response(null, { status: 204 });
        }) as typeof fetch);
        try {
            const { fake, container } = await renderView(true);
            expect(container.querySelector("button[aria-label='Attach images']")).not.toBeNull();
            const pane = container.querySelector("[data-sdk-chat-pane]");
            if (!pane) throw new Error("no chat pane");
            const file = new File([new Uint8Array(4)], "a.png", { type: "image/png" });
            const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
            Object.defineProperty(event, "clipboardData", { value: { files: [file], types: [] } });
            await act(async () => {
                pane.dispatchEvent(event);
                await Bun.sleep(0);
            });
            await flushMicrotasks();
            expect(posts).toHaveLength(1);
            expect(posts[0]?.url).toBe("http://127.0.0.1:4000/api/media/upload/tok");
            expect(posts[0]?.init?.method).toBe("POST");
            expect(posts[0]?.init?.body).toBe(file);
            expect(posts[0]?.init?.headers).toEqual({ "Content-Type": "image/png" });

            const textarea = container.querySelector("textarea");
            await act(async () => {
                textarea?.dispatchEvent(
                    new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
                );
                await Bun.sleep(0);
            });
            const prompts = fake.requests.filter((r) => r.type === MSG.SDK_SESSION_PROMPT);
            expect(prompts).toHaveLength(1);
            expect(prompts[0]?.payload).toMatchObject({
                sessionId: "sess-1",
                text: "",
                attachments: ["pending-1"],
            });
            expect(
                typeof (prompts[0]?.payload as { clientMessageId?: unknown } | undefined)
                    ?.clientMessageId,
            ).toBe("string");
        } finally {
            fetchSpy.mockRestore();
        }
    });

    test("no attach button when the agent takes no images", async () => {
        const { container } = await renderView(false);
        expect(container.querySelector("textarea")).not.toBeNull();
        expect(container.querySelector("button[aria-label='Attach images']")).toBeNull();
    });
});

describe("SdkSessionView slash commands", () => {
    async function renderView(answer: () => unknown, status: "idle" | "closed" = "idle") {
        const fake = createFakeTransport((type) => {
            if (type === MSG.SDK_SESSION_SUBSCRIBE) {
                return {
                    kind: "snapshot",
                    snapshot: makeBaseSnapshot({
                        status,
                        activeTurnId: null,
                        hasMoreHistory: false,
                        historyCursor: undefined,
                        items: [],
                    }),
                } satisfies SdkSessionSubscribeResponse;
            }
            if (type === MSG.SDK_SESSION_COMMANDS) return answer();
            return { success: true };
        });
        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        await act(async () => {
            root.render(
                <SdkSessionView backendId="local" sessionId="sess-1" transport={fake.transport} />,
            );
        });
        cleanups.push(() => {
            act(() => root.unmount());
            container.remove();
        });
        await flushMicrotasks();
        const textarea = container.querySelector("textarea");
        if (!textarea) throw new Error("no textarea");
        const type = async (value: string) => {
            await act(async () => {
                textarea.focus();
                Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
                    textarea,
                    value,
                );
                textarea.setSelectionRange(value.length, value.length);
                textarea.dispatchEvent(new Event("input", { bubbles: true }));
                await Bun.sleep(0);
            });
        };
        const commandRequests = () =>
            fake.requests.filter((r) => r.type === MSG.SDK_SESSION_COMMANDS);
        return { container, textarea, type, commandRequests };
    }

    test("typing / lists the session's commands, and a pick lands in the draft", async () => {
        const { textarea, type, commandRequests } = await renderView(() => ({
            commands: [{ name: "compact", description: "Shrink", kind: "command" }],
        }));
        expect(commandRequests()).toEqual([]);
        await type("/");
        await type("/c");
        expect(commandRequests()).toEqual([
            { type: MSG.SDK_SESSION_COMMANDS, payload: { sessionId: "sess-1" } },
        ]);
        const option = document.querySelector<HTMLElement>("[role='listbox'] [role='option']");
        expect(option?.textContent).toContain("/compact");
        act(() => option?.click());
        expect(textarea.value).toBe("/compact ");
        expect(textarea.selectionStart).toBe(9);
    });

    test("a backend without the request leaves typing alone", async () => {
        const { container, textarea, type, commandRequests } = await renderView(() => {
            throw new Error("No handler for message type: sdk-session:commands");
        });
        await type("/co");
        expect(commandRequests()).toHaveLength(1);
        expect(document.querySelector("[role='listbox']")).toBeNull();
        expect(document.body.textContent).not.toContain("Loading commands…");
        expect(container.querySelector("[role='alert']")).toBeNull();
        expect(textarea.value).toBe("/co");
    });

    test("a closed session asks for no commands", async () => {
        const { type, commandRequests } = await renderView(() => ({ commands: [] }), "closed");
        await type("/");
        expect(commandRequests()).toEqual([]);
        expect(document.querySelector("[role='listbox']")).toBeNull();
    });
});

describe("SdkSessionView readOnly", () => {
    const planApproval: SdkPendingApprovalRequest = {
        requestId: "plan-req",
        sessionId: "sess-1",
        turnId: "turn-1",
        kind: "approval",
        requestKind: "plan",
        title: "Approve plan",
        planItemId: "plan-1",
        createdAt: "2026-12-13T00:00:02.000Z",
        options: ["allow_once", "deny"],
    };
    const planItem = {
        id: "plan-1",
        turnId: "turn-1",
        createdAt: "2026-12-13T00:00:02.000Z",
        kind: "proposed_plan" as const,
        markdown: "Step one",
        streaming: false,
        status: "proposed" as const,
    };

    async function mount(readOnly: boolean, transport: SdkTransport) {
        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        const render = async (nextReadOnly: boolean) => {
            await act(async () => {
                root.render(
                    <SdkSessionView
                        backendId="local"
                        sessionId="sess-1"
                        transport={transport}
                        agentType="claude"
                        readOnly={nextReadOnly}
                    />,
                );
            });
            await flushMicrotasks();
        };
        await render(readOnly);
        cleanups.push(() => {
            act(() => root.unmount());
            container.remove();
        });
        return { container, render };
    }

    test("renders the transcript without subscribing, composing, or answering plans", async () => {
        const fake = createFakeTransport((type) => {
            if (type === MSG.SDK_SESSION_TRANSCRIPT) {
                return {
                    snapshot: makeBaseSnapshot({
                        generation: SDK_TRANSCRIPT_GENERATION,
                        lastSequence: 0,
                        status: "idle",
                        activeTurnId: null,
                        hasMoreHistory: false,
                        historyCursor: undefined,
                        items: [...makeBaseSnapshot().items, planItem],
                    }),
                };
            }
            throw new Error(`unexpected ${type}`);
        });
        const { container } = await mount(true, fake.transport);
        expect(container.textContent).toContain("Check the build");
        expect(container.textContent).toContain("Step one");
        expect(container.querySelector("textarea")).toBeNull();
        expect(fake.requests.map((r) => r.type)).toEqual([MSG.SDK_SESSION_TRANSCRIPT]);
    });

    test("switching a live view with a pending plan approval to readOnly drops its controls", async () => {
        const fake = createFakeTransport((type) => {
            if (type === MSG.SDK_SESSION_SUBSCRIBE) {
                return {
                    kind: "snapshot",
                    snapshot: makeBaseSnapshot({
                        items: [...makeBaseSnapshot().items, planItem],
                        pendingRequests: [planApproval],
                    }),
                } satisfies SdkSessionSubscribeResponse;
            }
            if (type === MSG.SDK_SESSION_TRANSCRIPT) {
                // Never resolves: the live snapshot stays on screen while it loads.
                return new Promise(() => {});
            }
            return { success: true };
        });
        const { container, render } = await mount(false, fake.transport);
        const hasApproveButton = () =>
            [...container.querySelectorAll("button")].some((b) =>
                /approve/i.test(b.textContent ?? ""),
            );
        expect(hasApproveButton()).toBe(true);
        expect(container.querySelector("textarea")).not.toBeNull();

        await render(true);
        expect(container.textContent).toContain("Step one");
        expect(hasApproveButton()).toBe(false);
        expect(container.querySelector("textarea")).toBeNull();
    });

    test("suppresses lost-edit warning when Save and Send broadcasts queue removal before RPC resolves", async () => {
        let resolveEdit!: () => void;
        const fake = createFakeTransport((type) => {
            if (type === MSG.SDK_SESSION_SUBSCRIBE) {
                return {
                    kind: "snapshot",
                    snapshot: makeBaseSnapshot({
                        status: "working",
                        activeTurnId: "turn-1",
                        activeSteering: true,
                        queuedPrompts: [
                            {
                                id: "qp-1",
                                revision: 1,
                                text: "original follow-up",
                                createdAt: "2026-12-13T00:00:05.000Z",
                            },
                        ],
                        queueRevision: 1,
                    }),
                } satisfies SdkSessionSubscribeResponse;
            }
            if (type === MSG.SDK_SESSION_QUEUE_EDIT) {
                return new Promise<Record<string, unknown>>((resolve) => {
                    resolveEdit = () => resolve({ success: true });
                });
            }
            return { success: true };
        });

        const { container } = await mount(false, fake.transport);

        // Open edit mode on qp-1
        const editBtn = container.querySelector<HTMLButtonElement>(
            "button[aria-label='Edit queued message']",
        );
        expect(editBtn).not.toBeNull();
        act(() => {
            editBtn?.click();
        });

        // Modify the text in the composer
        const textarea = container.querySelector<HTMLTextAreaElement>("textarea");
        expect(textarea).not.toBeNull();
        act(() => {
            if (!textarea) return;
            const setter = Object.getOwnPropertyDescriptor(
                HTMLTextAreaElement.prototype,
                "value",
            )?.set;
            setter?.call(textarea, "updated follow-up");
            textarea.dispatchEvent(new Event("input", { bubbles: true }));
        });

        // Trigger Save and Send (Mod+Enter without Shift)
        const isMacPlatform =
            typeof navigator !== "undefined" &&
            /Mac|iPod|iPhone|iPad/i.test(navigator.platform ?? "");
        act(() => {
            textarea?.dispatchEvent(
                new KeyboardEvent("keydown", {
                    key: "Enter",
                    metaKey: isMacPlatform,
                    ctrlKey: !isMacPlatform,
                    bubbles: true,
                }),
            );
        });
        await flushMicrotasks();

        const editReq = fake.requests.find((r) => r.type === MSG.SDK_SESSION_QUEUE_EDIT);
        expect(editReq?.payload).toMatchObject({
            sessionId: "sess-1",
            promptId: "qp-1",
            text: "updated follow-up",
            promote: true,
        });

        // Server broadcasts queue removal BEFORE resolving the edit RPC
        act(() => {
            fake.emit(MSG.SDK_SESSION_QUEUE_CHANGED, {
                sessionId: "sess-1",
                generation: "gen-1",
                revision: 2,
                queuedPrompts: [],
                queueHeld: false,
                activeSteering: true,
            });
        });

        // Now resolve the RPC
        await act(async () => {
            resolveEdit();
            await flushMicrotasks();
        });

        expect(container.querySelector("[data-testid='sdk-lost-edit-notice']")).toBeNull();
    });

    test("reconciles editor when Save and Send commits the edit but steering fails", async () => {
        let resolveEdit!: (value: Record<string, unknown>) => void;
        const fake = createFakeTransport((type, payload) => {
            if (type === MSG.SDK_SESSION_SUBSCRIBE) {
                return {
                    kind: "snapshot",
                    snapshot: makeBaseSnapshot({
                        status: "working",
                        activeTurnId: "turn-1",
                        activeSteering: true,
                        queuedPrompts: [
                            {
                                id: "qp-1",
                                revision: 1,
                                text: "original follow-up",
                                createdAt: "2026-12-13T00:00:05.000Z",
                            },
                        ],
                        queueRevision: 1,
                    }),
                } satisfies SdkSessionSubscribeResponse;
            }
            if (type === MSG.SDK_SESSION_QUEUE_EDIT) {
                const editPayload = payload as { promote?: boolean };
                if (editPayload.promote) {
                    return new Promise<Record<string, unknown>>((resolve) => {
                        resolveEdit = resolve;
                    });
                }
                return { success: true, committedRevision: 3 };
            }
            return { success: true };
        });

        const { container } = await mount(false, fake.transport);

        // Open edit mode on qp-1
        const editBtn = container.querySelector<HTMLButtonElement>(
            "button[aria-label='Edit queued message']",
        );
        act(() => {
            editBtn?.click();
        });

        const textarea = container.querySelector<HTMLTextAreaElement>("textarea");
        const setVal = (value: string) => {
            if (!textarea) return;
            const setter = Object.getOwnPropertyDescriptor(
                HTMLTextAreaElement.prototype,
                "value",
            )?.set;
            setter?.call(textarea, value);
            textarea.dispatchEvent(new Event("input", { bubbles: true }));
        };

        act(() => {
            setVal("edited follow-up");
        });

        // Trigger Save and Send (Mod+Enter)
        const isMacPlatform =
            typeof navigator !== "undefined" &&
            /Mac|iPod|iPhone|iPad/i.test(navigator.platform ?? "");
        act(() => {
            textarea?.dispatchEvent(
                new KeyboardEvent("keydown", {
                    key: "Enter",
                    metaKey: isMacPlatform,
                    ctrlKey: !isMacPlatform,
                    bubbles: true,
                }),
            );
        });
        await flushMicrotasks();

        // User keeps typing a further change while Save & Send is in flight
        act(() => {
            setVal("edited follow-up v2");
        });

        // Server commits revision 2 before steering fails and reports promoteError
        act(() => {
            fake.emit(MSG.SDK_SESSION_QUEUE_CHANGED, {
                sessionId: "sess-1",
                generation: "gen-1",
                revision: 2,
                queuedPrompts: [
                    {
                        id: "qp-1",
                        revision: 2,
                        text: "edited follow-up",
                        createdAt: "2026-12-13T00:00:05.000Z",
                    },
                ],
                queueHeld: false,
            });
        });

        await act(async () => {
            resolveEdit({
                success: true,
                committedRevision: 2,
                promoteError: "This agent version does not support mid-turn steering",
            });
            await flushMicrotasks();
        });

        // Plain Save (Enter) now submits expectedRevision: 2 (reconciled!) instead of stale 1
        await act(async () => {
            textarea?.dispatchEvent(
                new KeyboardEvent("keydown", {
                    key: "Enter",
                    bubbles: true,
                }),
            );
            await flushMicrotasks();
        });

        const editRequests = fake.requests.filter((r) => r.type === MSG.SDK_SESSION_QUEUE_EDIT);
        expect(editRequests).toHaveLength(2);
        expect(editRequests[1]?.payload).toMatchObject({
            sessionId: "sess-1",
            promptId: "qp-1",
            expectedRevision: 2,
            text: "edited follow-up v2",
        });
    });

    test("preserves unsaved queued edit when Save and Send hits a revision conflict from another client", async () => {
        let rejectEdit!: (err: Error) => void;
        const fake = createFakeTransport((type) => {
            if (type === MSG.SDK_SESSION_SUBSCRIBE) {
                return {
                    kind: "snapshot",
                    snapshot: makeBaseSnapshot({
                        status: "working",
                        activeTurnId: "turn-1",
                        activeSteering: true,
                        queuedPrompts: [
                            {
                                id: "qp-1",
                                revision: 1,
                                text: "original follow-up",
                                createdAt: "2026-12-13T00:00:05.000Z",
                            },
                        ],
                        queueRevision: 1,
                    }),
                } satisfies SdkSessionSubscribeResponse;
            }
            if (type === MSG.SDK_SESSION_QUEUE_EDIT) {
                return new Promise<Record<string, unknown>>((_resolve, reject) => {
                    rejectEdit = reject;
                });
            }
            return { success: true };
        });

        const { container } = await mount(false, fake.transport);

        const editBtn = container.querySelector<HTMLButtonElement>(
            "button[aria-label='Edit queued message']",
        );
        act(() => {
            editBtn?.click();
        });

        const textarea = container.querySelector<HTMLTextAreaElement>("textarea");
        act(() => {
            if (!textarea) return;
            const setter = Object.getOwnPropertyDescriptor(
                HTMLTextAreaElement.prototype,
                "value",
            )?.set;
            setter?.call(textarea, "my unsaved edit");
            textarea.dispatchEvent(new Event("input", { bubbles: true }));
        });

        // Another client edits qp-1 first, bumping its revision to 2
        act(() => {
            fake.emit(MSG.SDK_SESSION_QUEUE_CHANGED, {
                sessionId: "sess-1",
                generation: "gen-1",
                revision: 2,
                queuedPrompts: [
                    {
                        id: "qp-1",
                        revision: 2,
                        text: "other client edit",
                        createdAt: "2026-12-13T00:00:05.000Z",
                    },
                ],
                queueHeld: false,
                activeSteering: true,
            });
        });

        // This client triggers Save and Send with stale expectedRevision: 1
        const isMacPlatform =
            typeof navigator !== "undefined" &&
            /Mac|iPod|iPhone|iPad/i.test(navigator.platform ?? "");
        act(() => {
            textarea?.dispatchEvent(
                new KeyboardEvent("keydown", {
                    key: "Enter",
                    metaKey: isMacPlatform,
                    ctrlKey: !isMacPlatform,
                    bubbles: true,
                }),
            );
        });
        await flushMicrotasks();

        await act(async () => {
            rejectEdit(new Error("Queued message was modified by another edit"));
            await flushMicrotasks();
        });

        // Unsaved draft and editing mode must remain preserved
        expect(container.querySelector("[data-testid='sdk-composer-editing-bar']")).not.toBeNull();
        expect(textarea?.value).toBe("my unsaved edit");
        expect(container.textContent).toContain("Queued message was modified by another edit");
    });

    test("rebases surviving queued edit revision after ordinary Save succeeds while user kept typing", async () => {
        let resolveFirstSave!: (value: Record<string, unknown>) => void;
        let editCount = 0;
        const fake = createFakeTransport((type) => {
            if (type === MSG.SDK_SESSION_SUBSCRIBE) {
                return {
                    kind: "snapshot",
                    snapshot: makeBaseSnapshot({
                        status: "working",
                        activeTurnId: "turn-1",
                        queuedPrompts: [
                            {
                                id: "qp-1",
                                revision: 1,
                                text: "original",
                                createdAt: "2026-12-13T00:00:05.000Z",
                            },
                        ],
                        queueRevision: 1,
                    }),
                } satisfies SdkSessionSubscribeResponse;
            }
            if (type === MSG.SDK_SESSION_QUEUE_EDIT) {
                editCount += 1;
                if (editCount === 1) {
                    return new Promise<Record<string, unknown>>((resolve) => {
                        resolveFirstSave = resolve;
                    });
                }
                return { success: true, committedRevision: 3 };
            }
            return { success: true };
        });

        const { container } = await mount(false, fake.transport);

        const editBtn = container.querySelector<HTMLButtonElement>(
            "button[aria-label='Edit queued message']",
        );
        act(() => {
            editBtn?.click();
        });

        const textarea = container.querySelector<HTMLTextAreaElement>("textarea");
        const setVal = (value: string) => {
            if (!textarea) return;
            const setter = Object.getOwnPropertyDescriptor(
                HTMLTextAreaElement.prototype,
                "value",
            )?.set;
            setter?.call(textarea, value);
            textarea.dispatchEvent(new Event("input", { bubbles: true }));
        };

        act(() => {
            setVal("first save");
        });

        // Submit ordinary Save (Enter)
        act(() => {
            textarea?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        });
        await flushMicrotasks();

        // User keeps typing (e.g. after returning to tab) before first Save resolves
        act(() => {
            setVal("second save");
        });

        act(() => {
            fake.emit(MSG.SDK_SESSION_QUEUE_CHANGED, {
                sessionId: "sess-1",
                generation: "gen-1",
                revision: 2,
                queuedPrompts: [
                    {
                        id: "qp-1",
                        revision: 2,
                        text: "first save",
                        createdAt: "2026-12-13T00:00:05.000Z",
                    },
                ],
                queueHeld: false,
            });
        });

        await act(async () => {
            resolveFirstSave({ success: true, committedRevision: 2 });
            await flushMicrotasks();
        });

        // Draft text must stay "second save", and the next Save must send expectedRevision: 2
        expect(textarea?.value).toBe("second save");
        await act(async () => {
            textarea?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
            await flushMicrotasks();
        });

        const editRequests = fake.requests.filter((r) => r.type === MSG.SDK_SESSION_QUEUE_EDIT);
        expect(editRequests).toHaveLength(2);
        expect(editRequests[1]?.payload).toMatchObject({
            sessionId: "sess-1",
            promptId: "qp-1",
            expectedRevision: 2,
            text: "second save",
        });
    });

    test("keeps recovered edit text visible when copying to clipboard fails", async () => {
        const fake = createFakeTransport((type) => {
            if (type === MSG.SDK_SESSION_SUBSCRIBE) {
                return {
                    kind: "snapshot",
                    snapshot: makeBaseSnapshot({
                        status: "working",
                        activeTurnId: "turn-1",
                        queuedPrompts: [
                            {
                                id: "qp-1",
                                revision: 1,
                                text: "original",
                                createdAt: "2026-12-13T00:00:05.000Z",
                            },
                        ],
                        queueRevision: 1,
                    }),
                } satisfies SdkSessionSubscribeResponse;
            }
            return { success: true };
        });

        const origClipboard = navigator.clipboard;
        Object.defineProperty(navigator, "clipboard", {
            configurable: true,
            value: {
                writeText: async () => {
                    throw new Error("clipboard denied");
                },
            },
        });

        try {
            const { container } = await mount(false, fake.transport);
            const editBtn = container.querySelector<HTMLButtonElement>(
                "button[aria-label='Edit queued message']",
            );
            act(() => {
                editBtn?.click();
            });
            const textarea = container.querySelector<HTMLTextAreaElement>("textarea");
            act(() => {
                if (!textarea) return;
                const setter = Object.getOwnPropertyDescriptor(
                    HTMLTextAreaElement.prototype,
                    "value",
                )?.set;
                setter?.call(textarea, "precious unsaved edit");
                textarea.dispatchEvent(new Event("input", { bubbles: true }));
            });

            // External removal triggers lost-edit notice
            act(() => {
                fake.emit(MSG.SDK_SESSION_QUEUE_CHANGED, {
                    sessionId: "sess-1",
                    generation: "gen-1",
                    revision: 2,
                    queuedPrompts: [],
                    queueHeld: false,
                });
            });

            expect(container.querySelector("[data-testid='sdk-lost-edit-notice']")).not.toBeNull();
            expect(container.querySelector("[data-testid='sdk-lost-edit-text']")?.textContent).toBe(
                "precious unsaved edit",
            );

            const copyBtn = Array.from(container.querySelectorAll("button")).find((b) =>
                b.textContent?.includes("Copy edited text"),
            );
            await act(async () => {
                copyBtn?.click();
                await flushMicrotasks();
            });

            // Notice and text MUST remain visible after clipboard failure
            expect(container.querySelector("[data-testid='sdk-lost-edit-notice']")).not.toBeNull();
            expect(container.querySelector("[data-testid='sdk-lost-edit-text']")?.textContent).toBe(
                "precious unsaved edit",
            );
        } finally {
            Object.defineProperty(navigator, "clipboard", {
                configurable: true,
                value: origClipboard,
            });
        }
    });
});

describe("SdkSessionView key requests", () => {
    function secretRequest(id: string, overrides?: Partial<SdkSecretRequestItem>) {
        return {
            id,
            turnId: "turn-1",
            createdAt: "2026-12-13T00:00:03.000Z",
            kind: "secret_request",
            label: `KEY_${id}`,
            reason: "Needed. Get it at https://example.com/keys",
            status: "pending",
            ...overrides,
        } satisfies SdkSecretRequestItem;
    }

    async function mountView(
        snapshot: Partial<SdkSessionSnapshot>,
        opts?: { readOnly?: boolean; answer?: () => unknown },
    ) {
        const fake = createFakeTransport((type) => {
            const full = makeBaseSnapshot({ hasMoreHistory: false, ...snapshot });
            if (type === MSG.SDK_SESSION_SUBSCRIBE) return { kind: "snapshot", snapshot: full };
            if (type === MSG.SDK_SESSION_TRANSCRIPT) return { snapshot: full };
            if (type === MSG.SDK_SESSION_ANSWER_SECRET && opts?.answer) return opts.answer();
            return { success: true };
        });
        const opened: string[] = [];
        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        await act(async () => {
            root.render(
                <SdkSessionView
                    backendId="local"
                    sessionId="sess-1"
                    transport={fake.transport}
                    agentType="claude"
                    readOnly={opts?.readOnly}
                    callbacks={{ onOpenExternalUrl: (url) => opened.push(url) }}
                />,
            );
        });
        cleanups.push(() => act(() => root.unmount()));
        await flushMicrotasks();
        let sequence = 2;
        const card = (id: string) =>
            container.querySelector<HTMLFormElement>(`form[aria-label="Key request: KEY_${id}"]`);
        return {
            container,
            opened,
            requests: fake.requests,
            card,
            input: (id: string) => {
                const found = card(id)?.querySelector("input");
                if (!found) throw new Error(`no input for ${id}`);
                return found;
            },
            send(event: SdkStreamEnvelope["event"]) {
                sequence += 1;
                act(() => fake.emit(MSG.SDK_SESSION_EVENT, makeEnvelope(sequence, event)));
            },
        };
    }

    function typeInto(field: HTMLInputElement | HTMLTextAreaElement, text: string) {
        const prototype =
            field instanceof HTMLTextAreaElement
                ? window.HTMLTextAreaElement.prototype
                : window.HTMLInputElement.prototype;
        act(() => {
            Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(field, text);
            field.dispatchEvent(new Event("input", { bubbles: true }));
        });
    }

    test("what is typed stays in its card while the chat goes on and another card opens", async () => {
        const { container, card, input, send } = await mountView({
            openSecretRequests: [secretRequest("a")],
        });
        const field = input("a");
        typeInto(field, "made-up-value");
        field.focus();

        send({
            type: "item.upsert",
            item: {
                id: "a-1",
                turnId: "turn-1",
                createdAt: "2026-12-13T00:00:04.000Z",
                kind: "assistant_message",
                text: "Meanwhile…",
                streaming: true,
            },
        });
        send({
            type: "request.opened",
            request: {
                requestId: "req-1",
                sessionId: "sess-1",
                turnId: "turn-1",
                kind: "approval",
                requestKind: "command",
                title: "Run it",
                createdAt: "2026-12-13T00:00:05.000Z",
                options: ["allow_once", "deny"],
            },
        });
        send({
            type: "item.upsert",
            item: secretRequest("b", { createdAt: "2026-12-13T00:00:06.000Z" }),
        });

        expect(input("a")).toBe(field);
        expect(field.value).toBe("made-up-value");
        expect(document.activeElement).toBe(field);
        expect(input("b").value).toBe("");
        const headers = container.querySelectorAll<HTMLElement>("[data-request-header]");
        expect(Array.from(headers, (el) => el.dataset.requestHeader)).toEqual(["a", "req-1", "b"]);
        expect(card("b")?.closest("[inert]")).not.toBeNull();
    });

    test("Save sends the answer for its request and nothing else, and the settled card goes", async () => {
        const { card, input, requests, send } = await mountView({
            openSecretRequests: [secretRequest("a")],
        });
        typeInto(input("a"), "made-up-value");
        await act(async () => {
            card("a")?.requestSubmit();
            await Promise.resolve();
        });
        expect(
            requests.filter(({ payload }) => JSON.stringify(payload).includes("made-up")),
        ).toEqual([
            {
                type: MSG.SDK_SESSION_ANSWER_SECRET,
                payload: {
                    sessionId: "sess-1",
                    requestId: "a",
                    reply: { type: "save", values: { value: "made-up-value" } },
                },
            },
        ]);
        send({
            type: "item.upsert",
            item: secretRequest("a", { status: "saved", delivery: "sending" }),
        });
        expect(card("a")?.closest("[inert]")).not.toBeNull();
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 320));
        });
        expect(card("a")).toBeNull();
    });

    test("a refusal is shown in the card, not over the chat", async () => {
        const { container, card, input } = await mountView(
            { openSecretRequests: [secretRequest("a")] },
            {
                answer: () => {
                    throw new Error("This request was already answered.");
                },
            },
        );
        typeInto(input("a"), "made-up-value");
        await act(async () => {
            card("a")?.requestSubmit();
            await Promise.resolve();
        });
        await flushMicrotasks();
        expect(card("a")?.querySelector("[role='alert']")?.textContent).toBe(
            "This request was already answered.",
        );
        expect(container.querySelectorAll("[role='alert']")).toHaveLength(1);
    });

    test("nothing typed or said about a pending card is left once its answer is unconfirmed", async () => {
        const { card, input, send } = await mountView(
            { openSecretRequests: [secretRequest("a")] },
            {
                answer: () => {
                    throw new Error("Connection lost");
                },
            },
        );
        typeInto(input("a"), "made-up-value");
        await act(async () => {
            card("a")?.requestSubmit();
            await Promise.resolve();
        });
        await flushMicrotasks();
        expect(card("a")?.textContent).toContain("Connection lost");
        send({
            type: "item.upsert",
            item: secretRequest("a", { status: "saved", delivery: "unconfirmed" }),
        });
        expect(card("a")?.textContent).toContain("This may not have reached the agent.");
        expect(card("a")?.textContent).not.toContain("Connection lost");
    });

    test("the owner can write to the chat while a card is open", async () => {
        const { container, requests } = await mountView({
            status: "idle",
            activeTurnId: null,
            openSecretRequests: [secretRequest("a")],
        });
        const composer = container.querySelector("textarea");
        if (!composer) throw new Error("no composer");
        typeInto(composer, "Go on without it");
        await act(async () => {
            composer.dispatchEvent(
                new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
            );
            await Promise.resolve();
        });
        expect(requests.filter(({ type }) => type === MSG.SDK_SESSION_PROMPT)).toHaveLength(1);
    });

    test("the link opens outside the app", async () => {
        const { card, opened } = await mountView({ openSecretRequests: [secretRequest("a")] });
        act(() => card("a")?.querySelector("a")?.click());
        expect(opened).toEqual(["https://example.com/keys"]);
    });

    test("a chat that can only be read shows no card, and says that it wasn't answered", async () => {
        const { container, card } = await mountView(
            { items: [secretRequest("a")], openSecretRequests: [secretRequest("a")] },
            { readOnly: true },
        );
        expect(container.textContent).toContain("KEY_a · Not answered");
        expect(card("a")).toBeNull();
    });
});
