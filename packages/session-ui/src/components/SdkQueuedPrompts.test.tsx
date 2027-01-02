import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { SdkQueuedPrompt } from "@taskflow/shared";
import type { SdkTransport } from "../types";
import { SdkMediaProvider } from "../media/MediaContext";
import { SdkQueuedPrompts } from "./SdkQueuedPrompts";

// @ts-expect-error react act env flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;

afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
});

function makePrompt(id: string, text: string, extra?: Partial<SdkQueuedPrompt>): SdkQueuedPrompt {
    return {
        id,
        revision: 1,
        text,
        createdAt: "2026-12-21T00:00:00.000Z",
        ...extra,
    };
}

describe("SdkQueuedPrompts", () => {
    test("renders dashed queued bubbles, collapses > 3 items, and expands on click", () => {
        const container = document.createElement("div");
        document.body.appendChild(container);
        root = createRoot(container);

        const prompts = [
            makePrompt("q1", "First follow-up"),
            makePrompt("q2", "Second follow-up"),
            makePrompt("q3", "Third follow-up"),
            makePrompt("q4", "Fourth follow-up"),
        ];

        act(() => {
            root?.render(
                <SdkQueuedPrompts
                    queuedPrompts={prompts}
                    queueHeld={false}
                    isRunning={true}
                    activeSteering={true}
                    pendingRequestsCount={0}
                />,
            );
        });

        expect(container.querySelectorAll("[data-testid='sdk-queued-prompt-row']")).toHaveLength(2);
        expect(container.textContent).toContain("First follow-up");
        expect(container.textContent).toContain("Second follow-up");
        expect(container.textContent).not.toContain("Fourth follow-up");

        const toggle = [...container.querySelectorAll("button")].find((btn) =>
            btn.textContent?.includes("Show all 4 queued"),
        );
        expect(toggle).toBeDefined();
        act(() => {
            toggle?.click();
        });
        expect(container.querySelectorAll("[data-testid='sdk-queued-prompt-row']")).toHaveLength(4);
        expect(container.textContent).toContain("Fourth follow-up");
    });

    test("shows Send now when held or steering-eligible, hides for slash commands and readOnly", async () => {
        const container = document.createElement("div");
        document.body.appendChild(container);
        root = createRoot(container);

        const sent: string[] = [];
        const removed: string[] = [];
        const edited: string[] = [];
        const reordered: Array<[string, string | null]> = [];

        const prompts = [makePrompt("q1", "Normal prompt"), makePrompt("q2", "/compact")];

        act(() => {
            root?.render(
                <SdkQueuedPrompts
                    queuedPrompts={prompts}
                    queueHeld={false}
                    isRunning={true}
                    activeSteering={true}
                    pendingRequestsCount={0}
                    onSendNow={(id) => {
                        sent.push(id);
                    }}
                    onRemove={(id) => {
                        removed.push(id);
                    }}
                    onEdit={(p) => {
                        edited.push(p.id);
                    }}
                    onReorder={(id, before) => {
                        reordered.push([id, before]);
                    }}
                />,
            );
        });

        // Only Normal prompt gets Send now while running (slash command cannot steer)
        const sendNowButtons = [...container.querySelectorAll("button")].filter((btn) =>
            btn.textContent?.includes("Send now"),
        );
        expect(sendNowButtons).toHaveLength(1);
        await act(async () => {
            sendNowButtons[0]?.click();
        });
        expect(sent).toEqual(["q1"]);

        // Edit and Remove and Move up work
        const editBtns = container.querySelectorAll<HTMLButtonElement>(
            "button[aria-label='Edit queued message']",
        );
        act(() => editBtns[0]?.click());
        expect(edited).toEqual(["q1"]);

        const moveUpBtns = container.querySelectorAll<HTMLButtonElement>(
            "button[aria-label='Move queued message up']",
        );
        expect(moveUpBtns[0]?.disabled).toBe(true);
        expect(moveUpBtns[1]?.disabled).toBe(false);
        await act(async () => {
            moveUpBtns[1]?.click();
        });
        expect(reordered).toEqual([["q2", "q1"]]);

        const removeBtns = container.querySelectorAll<HTMLButtonElement>(
            "button[aria-label='Remove queued message']",
        );
        await act(async () => {
            removeBtns[1]?.click();
        });
        expect(removed).toEqual(["q2"]);

        // Read-only hides all action buttons
        act(() => {
            root?.render(
                <SdkQueuedPrompts
                    queuedPrompts={prompts}
                    queueHeld={true}
                    isRunning={false}
                    pendingRequestsCount={0}
                    readOnly
                />,
            );
        });
        expect(container.querySelector("[data-testid='sdk-queue-paused-label']")).not.toBeNull();
        expect(container.querySelectorAll("button")).toHaveLength(0);
    });

    test("renders optimistic Saving row, deduplicates against matching clientMessageId, and marks uncertain delivery", () => {
        const container = document.createElement("div");
        document.body.appendChild(container);
        root = createRoot(container);

        act(() => {
            root?.render(
                <SdkQueuedPrompts
                    queuedPrompts={[
                        makePrompt("q1", "Server row", {
                            clientMessageId: "cm_1",
                            deliveryState: "uncertain",
                        }),
                    ]}
                    optimisticQueuedPrompts={[
                        {
                            clientMessageId: "cm_1",
                            text: "Server row",
                            createdAt: "2026-12-21T00:00:00.000Z",
                        },
                        {
                            clientMessageId: "cm_2",
                            text: "In flight row",
                            createdAt: "2026-12-21T00:00:01.000Z",
                        },
                    ]}
                    queueHeld={true}
                    isRunning={false}
                    pendingRequestsCount={0}
                />,
            );
        });

        expect(container.querySelectorAll("[data-testid='sdk-queued-prompt-row']")).toHaveLength(2);
        expect(
            container.querySelector("[data-testid='sdk-queued-uncertain-badge']"),
        ).not.toBeNull();
        expect(container.textContent).toContain("Saving");
        expect(container.textContent).toContain("In flight row");
    });

    test("disables Edit on all rows while another queued message is actively being edited", () => {
        const container = document.createElement("div");
        document.body.appendChild(container);
        root = createRoot(container);

        let editedId: string | null = null;
        act(() => {
            root?.render(
                <SdkQueuedPrompts
                    queuedPrompts={[makePrompt("q1", "First"), makePrompt("q2", "Second")]}
                    optimisticQueuedPrompts={[]}
                    queueHeld={false}
                    isRunning={true}
                    pendingRequestsCount={0}
                    editingPromptId="q1"
                    onEdit={(p) => {
                        editedId = p.id;
                    }}
                />,
            );
        });

        const editButtons = Array.from(
            container.querySelectorAll<HTMLButtonElement>(
                "button[aria-label='Edit queued message']",
            ),
        );
        expect(editButtons).toHaveLength(1);
        expect(editButtons[0]?.disabled).toBe(true);
        act(() => {
            editButtons[0]?.click();
        });
        expect(editedId).toBeNull();
    });

    test("shows which agent wrote a queued message, and still lets the owner handle it", async () => {
        const container = document.createElement("div");
        document.body.appendChild(container);
        root = createRoot(container);
        const sent: string[] = [];
        act(() => {
            root?.render(
                <SdkQueuedPrompts
                    queuedPrompts={[
                        // Not a command: the agent gets it with a line in front that names the sender.
                        makePrompt("q1", "/compact", {
                            sender: { sessionId: "astra-1", label: "Astra: iPad", canReply: true },
                        }),
                        makePrompt("q2", "Mine"),
                    ]}
                    queueHeld={false}
                    isRunning={true}
                    activeSteering={true}
                    pendingRequestsCount={0}
                    onSendNow={(id) => {
                        sent.push(id);
                    }}
                />,
            );
        });

        const [first, second] = container.querySelectorAll("[data-testid='sdk-queued-prompt-row']");
        expect(first?.textContent).toContain("from Astra: iPad");
        expect(second?.querySelector("[data-testid='sdk-message-sender']")).toBeNull();
        expect(first?.querySelector("button[aria-label='Edit queued message']")).not.toBeNull();
        expect(first?.querySelector("button[aria-label='Remove queued message']")).not.toBeNull();
        const sendNow = [...(first?.querySelectorAll("button") ?? [])].find((button) =>
            button.textContent?.includes("Send now"),
        );
        await act(async () => {
            sendNow?.click();
        });
        expect(sent).toEqual(["q1"]);
    });

    test("optimistic preview thumbnail keeps the lightbox open until unmounted", async () => {
        const container = document.createElement("div");
        document.body.appendChild(container);
        root = createRoot(container);

        const transport: SdkTransport = {
            sendRequest: () => Promise.reject(new Error("unexpected")),
            subscribeEvents: () => () => {},
        };
        const optimistic = [
            {
                clientMessageId: "cm_preview",
                text: "With image",
                createdAt: "2026-12-21T00:00:00.000Z",
                previewImages: [{ id: "p1", name: "shot.png", previewUrl: "blob:preview-1" }],
            },
        ];

        await act(async () => {
            root?.render(
                <SdkMediaProvider sessionId="s1" transport={transport} media={undefined}>
                    <SdkQueuedPrompts
                        queuedPrompts={[]}
                        optimisticQueuedPrompts={optimistic}
                        queueHeld={false}
                        isRunning={true}
                        pendingRequestsCount={0}
                    />
                </SdkMediaProvider>,
            );
        });

        const previewBtn = container.querySelector<HTMLButtonElement>(
            "button[aria-label='Preview shot.png']",
        );
        expect(previewBtn).not.toBeNull();

        await act(async () => {
            previewBtn?.click();
        });
        expect(document.querySelector('[role="dialog"]')).not.toBeNull();

        // Removing the optimistic row closes the viewer showing its preview gallery.
        await act(async () => {
            root?.render(
                <SdkMediaProvider sessionId="s1" transport={transport} media={undefined}>
                    <SdkQueuedPrompts
                        queuedPrompts={[]}
                        optimisticQueuedPrompts={[]}
                        queueHeld={false}
                        isRunning={true}
                        pendingRequestsCount={0}
                    />
                </SdkMediaProvider>,
            );
        });
        expect(document.querySelector('[role="dialog"]')).toBeNull();
    });
});
