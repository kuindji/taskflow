import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import {
    MSG,
    type MediaUrlCreatePayload,
    type SdkAssistantMessageItem,
    type SdkSecretRequestItem,
    type SdkTurnItem,
    type SdkSteerState,
} from "@taskflow/shared";
import { makeSdkSessionKey, useSdkSessionStore } from "../store/sdk-session-store";
import type { SdkSessionMedia, SdkTransport } from "../types";
import type { MediaHostCallbacks } from "../media/media-context";
import type { MediaItem } from "../media/media-items";
import { SdkMediaProvider } from "../media/MediaContext";
import { SdkTimeline } from "./SdkTimeline";

// @ts-expect-error react act env flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: (() => void)[] = [];
const SESSION_KEY = makeSdkSessionKey("b1", "s1");

afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
    document.body.innerHTML = "";
    useSdkSessionStore.setState({ sessions: {} });
});

const MEDIA: SdkSessionMedia = {
    origin: "http://127.0.0.1:4000",
    readSupported: true,
    attachmentsSupported: true,
    htmlRenderSupported: false,
};

const BASE = { turnId: "turn-1", createdAt: "2026-12-18T00:00:00.000Z" };

function seed(
    items: SdkTurnItem[],
    opts?: {
        working?: boolean;
        pendingRequests?: Parameters<typeof useSdkSessionStore.setState>[0] extends never
            ? never
            : NonNullable<
                  ReturnType<typeof useSdkSessionStore.getState>["sessions"][string]
              >["pendingRequests"];
    },
) {
    useSdkSessionStore.setState({
        sessions: {
            [SESSION_KEY]: {
                backendId: "b1",
                sessionId: "s1",
                connectionState: "ready",
                generation: "gen-1",
                snapshotEpoch: 1,
                lastSequence: 1,
                hasMoreHistory: false,
                loadingHistory: false,
                snapshotMeta: {
                    state: opts?.working ? "working" : "idle",
                    turnStatus: opts?.working ? "running" : "completed",
                    activeTurnId: opts?.working ? "turn-1" : null,
                },
                itemOrder: items.map((item) => item.id),
                itemsById: Object.fromEntries(items.map((item) => [item.id, item])),
                itemDetailLoading: {},
                fileSearchFullOutputByItemId: {},
                fileSearchStreamOutputByItemId: {},
                pendingRequests: opts?.pendingRequests ?? [],
                openSecretRequests: [],
                queuedPrompts: [],
                queueHeld: false,
                queueRevision: 0,
                optimisticQueuedPrompts: [],
            },
        },
    });
}

async function mount(
    items: SdkTurnItem[],
    mediaOverride?: Partial<SdkSessionMedia>,
    opts?: {
        hideWorkDetails?: boolean;
        readOnly?: boolean;
        working?: boolean;
        pendingRequests?: NonNullable<
            ReturnType<typeof useSdkSessionStore.getState>["sessions"][string]
        >["pendingRequests"];
        host?: MediaHostCallbacks;
    },
) {
    seed(items, opts);
    const mints: MediaUrlCreatePayload[] = [];
    const viewer: { items: MediaItem[]; index: number }[] = [];
    const transport: SdkTransport = {
        sendRequest<TRes>(type: string, payload: unknown): Promise<TRes> {
            if (type !== MSG.MEDIA_URL_CREATE) return Promise.reject(new Error(type));
            mints.push(payload as MediaUrlCreatePayload);
            const response = {
                url: `/api/media/t${mints.length}/file`,
                expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
            };
            return Promise.resolve(response as TRes);
        },
        subscribeEvents: () => () => {},
    };
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    cleanups.push(() => act(() => root.unmount()));
    await act(async () => {
        root.render(
            <SdkMediaProvider
                sessionId="s1"
                transport={transport}
                media={{ ...MEDIA, ...mediaOverride }}
                host={opts?.host}
                openViewer={(galleryItems, index) => viewer.push({ items: galleryItems, index })}>
                <SdkTimeline
                    sessionKey={SESSION_KEY}
                    hideWorkDetails={opts?.hideWorkDetails}
                    readOnly={opts?.readOnly}
                />
            </SdkMediaProvider>,
        );
    });
    await act(async () => {
        await Promise.resolve();
    });
    return { container, mints, viewer };
}

function click(el: Element) {
    act(() => {
        el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
}

function message(
    id: string,
    text: string,
    phase?: SdkAssistantMessageItem["phase"],
    streaming = false,
): SdkAssistantMessageItem {
    return { ...BASE, id, kind: "assistant_message", text, streaming, ...(phase ? { phase } : {}) };
}
const note = (id: string, text: string) => message(id, text, "commentary");
const reply = (id: string, text: string) => message(id, text, "final_answer");

function step(id: string, status: "running" | "completed" = "completed"): SdkTurnItem {
    return { ...BASE, id, kind: "command_execution", command: "bun test", status, output: "" };
}

function attachment(id: string) {
    return { id, name: `${id}.png`, mimeType: "image/png", sizeBytes: 10 };
}

describe("SdkTimeline messages from other agents", () => {
    const fromAgent: SdkTurnItem = {
        ...BASE,
        id: "u1",
        kind: "user_message",
        text: "I need the iPad",
        sender: { sessionId: "astra-1", label: "Astra: iPad", canReply: true },
    };
    const bubble = (container: HTMLElement, text: string) =>
        [...container.querySelectorAll("div")].filter((el) => el.textContent === text).at(-1)
            ?.parentElement;
    const openButton = (container: HTMLElement) =>
        container.querySelector<HTMLButtonElement>("button[aria-label='Open chat Astra: iPad']");

    test("shows who wrote it, in a neutral bubble", async () => {
        const { container } = await mount([fromAgent]);
        expect(container.textContent).toContain("from Astra: iPad");
        const classes = bubble(container, "I need the iPad")?.className;
        expect(classes).toContain("bg-card");
        expect(classes).toContain("border-border");
        expect(classes).not.toContain("--message-fill");
        expect(classes).not.toContain("--message-border");
    });

    test("leaves the owner's messages as they are", async () => {
        const { container } = await mount([
            { ...BASE, id: "u1", kind: "user_message", text: "Go on" },
        ]);
        expect(container.querySelector("[data-testid='sdk-message-sender']")).toBeNull();
        const classes = bubble(container, "Go on")?.className;
        expect(classes).toContain("--message-fill");
        expect(classes).toContain("--message-border");
        expect(classes).not.toContain("bg-card");
    });

    test("the name opens the chat that wrote", async () => {
        const opened: string[] = [];
        const { container } = await mount([fromAgent], undefined, {
            host: { chatOpener: (sessionId) => () => opened.push(sessionId) },
        });
        const button = openButton(container);
        expect(button).not.toBeNull();
        if (button) click(button);
        expect(opened).toEqual(["astra-1"]);
    });

    test("the name of a closed chat is plain text", async () => {
        const { container } = await mount([fromAgent], undefined, {
            host: { chatOpener: () => null },
        });
        expect(container.textContent).toContain("from Astra: iPad");
        expect(openButton(container)).toBeNull();
    });

    test("the name becomes plain text when the chat has closed since", async () => {
        const opened: string[] = [];
        let isOpen = true;
        const { container } = await mount([fromAgent], undefined, {
            host: {
                chatOpener: (sessionId) => (isOpen ? () => opened.push(sessionId) : null),
            },
        });
        isOpen = false;
        const button = openButton(container);
        expect(button).not.toBeNull();
        if (button) click(button);
        expect(opened).toEqual([]);
        expect(openButton(container)).toBeNull();
        expect(container.textContent).toContain("from Astra: iPad");
    });

    test("the name can be clicked when the chat has opened since", async () => {
        let isOpen = false;
        const { container } = await mount([fromAgent], undefined, {
            host: { chatOpener: () => (isOpen ? () => {} : null) },
        });
        isOpen = true;
        expect(openButton(container)).toBeNull();
        const name = container.querySelector("[data-testid='sdk-message-sender']");
        act(() => {
            // React takes `pointerenter` from this.
            name?.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
        });
        expect(openButton(container)).not.toBeNull();
    });
});

describe("SdkTimeline steers", () => {
    const labelOf = async (steer?: SdkSteerState) => {
        const { container } = await mount([
            {
                ...BASE,
                id: "u1",
                kind: "user_message",
                text: "Use bun",
                ...(steer ? { steer } : {}),
            },
        ]);
        return container.querySelector("[data-testid='sdk-message-steer']")?.textContent ?? null;
    };

    test("says whether the agent has read a message sent into its turn", async () => {
        expect(await labelOf("waiting")).toBe("Steer · waiting to be read");
        expect(await labelOf("sent")).toBe("Steer");
        expect(await labelOf("unread")).toBe("Steer · not read");
    });

    test("says nothing under a message that started its turn", async () => {
        expect(await labelOf()).toBeNull();
    });
});

describe("SdkTimeline media", () => {
    test("a user message with three attachments shows a collage of three", async () => {
        const { container, mints, viewer } = await mount([
            {
                ...BASE,
                id: "u1",
                kind: "user_message",
                text: "look",
                attachments: [attachment("a1"), attachment("a2"), attachment("a3")],
            },
        ]);
        const collage = container.querySelector("[data-attachment-collage]");
        expect(collage).not.toBeNull();
        expect(collage?.querySelectorAll("img")).toHaveLength(3);
        expect(mints.map((mint) => mint.resource)).toEqual([
            { kind: "attachment", attachmentId: "a1" },
            { kind: "attachment", attachmentId: "a2" },
            { kind: "attachment", attachmentId: "a3" },
        ]);
        const third = collage?.querySelectorAll("img")[2];
        if (!third) throw new Error("no third image");
        click(third);
        expect(viewer[0]?.items.map((item) => item.name)).toEqual(["a1.png", "a2.png", "a3.png"]);
        expect(viewer[0]?.index).toBe(2);
    });

    test("a lone attachment keeps its own shape and shrinks with a narrow pane", async () => {
        const { container } = await mount([
            {
                ...BASE,
                id: "u1",
                kind: "user_message",
                text: "",
                attachments: [{ ...attachment("a1"), width: 800, height: 400 }],
            },
        ]);
        expect(container.querySelector("[data-attachment-collage]")).toBeNull();
        const img = container.querySelector("img");
        expect(img?.style.width).toBe("384px");
        // No fixed height: a narrower pane scales it down (max-width: 100%) instead of cropping.
        expect(img?.style.aspectRatio).toBe("384 / 192");
        expect(img?.style.height).toBe("");
        expect(img?.classList.contains("max-w-full")).toBe(true);
    });

    test("a user message's gallery holds its attachments only", async () => {
        const { container, viewer } = await mount([
            {
                ...BASE,
                id: "u1",
                kind: "user_message",
                text: "compare with ![](/tmp/other.png)",
                attachments: [attachment("a1")],
            },
        ]);
        const img = container.querySelector("img");
        if (!img) throw new Error("no attachment image");
        click(img);
        expect(viewer[0]?.items.map((item) => item.name)).toEqual(["a1.png"]);
    });

    test("a mounted read going running → completed mints once for strip and card", async () => {
        const read = (status: "running" | "completed"): SdkTurnItem => ({
            ...BASE,
            id: "r1",
            kind: "file_read",
            path: "/tmp/a.png",
            status,
        });
        const user: SdkTurnItem = { ...BASE, id: "u1", kind: "user_message", text: "go" };
        const { container, mints } = await mount([user, read("running")]);
        // Open the work group, then the Read row inside it.
        for (const selector of [
            "button[aria-expanded=false]",
            "[role=button][aria-expanded=false]",
        ]) {
            const toggle = Array.from(container.querySelectorAll<HTMLElement>(selector)).find(
                (el) => el.textContent?.includes("Read"),
            );
            if (!toggle) throw new Error(`no ${selector}`);
            click(toggle);
        }
        expect(mints).toHaveLength(0);
        expect(container.querySelectorAll("[data-pending-image]")).toHaveLength(2);
        expect(container.querySelector("img")).toBeNull();

        await act(async () => {
            seed([user, read("completed")]);
        });
        await act(async () => {
            await Promise.resolve();
        });
        expect(mints).toHaveLength(1);
        expect(container.querySelector("[data-pending-image]")).toBeNull();
        const images = Array.from(container.querySelectorAll("img"));
        expect(images).toHaveLength(2);
        const strip = container.querySelector("[data-image-gallery]");
        expect(images.filter((img) => strip?.contains(img))).toHaveLength(1);
        for (const img of images) {
            expect(img.getAttribute("src")).toBe("http://127.0.0.1:4000/api/media/t1/file");
        }
    });

    test("the work group strip lists each viewed image once and opens with its own items", async () => {
        const read = (id: string, path: string) => ({
            ...BASE,
            id,
            kind: "file_read" as const,
            path,
            status: "completed" as const,
        });
        const { container, viewer } = await mount([
            { ...BASE, id: "u1", kind: "user_message", text: "go" },
            read("r1", "/tmp/a.png"),
            read("r2", "/tmp/notes.txt"),
            read("r3", "/tmp/a.png"),
            read("r4", "/tmp/b.png"),
        ]);
        const strip = container.querySelector("[data-image-gallery]");
        if (!strip) throw new Error("no strip");
        const images = strip.querySelectorAll("img");
        expect(images).toHaveLength(2);
        click(images[1]);
        expect(viewer[0]?.items.map((item) => item.path)).toEqual(["/tmp/a.png", "/tmp/b.png"]);
        expect(viewer[0]?.index).toBe(1);
    });

    test("a generated image follows the assistant text and shares its gallery", async () => {
        const { container, viewer } = await mount([
            { ...BASE, id: "u1", kind: "user_message", text: "draw" },
            {
                ...BASE,
                id: "a1",
                kind: "assistant_message",
                text: "Here: ![chart](/tmp/chart.png)",
                streaming: false,
                generatedImages: [{ path: "/tmp/gen.png" }],
            },
        ]);
        const images = Array.from(container.querySelectorAll("img"));
        expect(images).toHaveLength(2);
        const generated = container.querySelector<HTMLImageElement>("[data-generated-images] img");
        if (!generated) throw new Error("no generated image");
        expect(images.indexOf(generated)).toBe(1);
        click(generated);
        expect(viewer[0]?.items.map((item) => item.path)).toEqual([
            "/tmp/chart.png",
            "/tmp/gen.png",
        ]);
        expect(viewer[0]?.index).toBe(1);
        click(images[0]);
        expect(viewer[1]?.items).toHaveLength(2);
        expect(viewer[1]?.index).toBe(0);
    });

    test("completed html renders appear after the collapsed work group, not inside it", async () => {
        const fetchSettings = (
            window as unknown as {
                happyDOM?: {
                    settings?: {
                        fetch?: {
                            interceptor: {
                                beforeAsyncRequest?: (opts: {
                                    window: { Response: typeof Response };
                                }) => Promise<Response>;
                            } | null;
                        };
                    };
                };
            }
        ).happyDOM?.settings?.fetch;
        if (fetchSettings) {
            fetchSettings.interceptor = {
                beforeAsyncRequest: async ({ window: win }) =>
                    new win.Response("<!doctype html>", {
                        status: 200,
                        headers: { "Content-Type": "text/html" },
                    }),
            };
        }
        cleanups.push(() => {
            if (fetchSettings) fetchSettings.interceptor = null;
        });

        const { container } = await mount(
            [
                { ...BASE, id: "u1", kind: "user_message", text: "render a chart" },
                {
                    ...BASE,
                    id: "tc1",
                    kind: "tool_call",
                    toolName: "taskflow/html_render",
                    status: "completed",
                    htmlRender: { renderId: "r-chart", title: "Revenue Chart", height: 300 },
                },
            ],
            { htmlRenderSupported: true },
        );

        const toggle = container.querySelector<HTMLButtonElement>("button[aria-expanded=false]");
        expect(toggle).not.toBeNull();
        const collapsedCard = toggle?.closest("div");
        const iframe = container.querySelector<HTMLIFrameElement>('iframe[title="Revenue Chart"]');
        expect(iframe).not.toBeNull();
        // The render frame is a sibling after the collapsed card, never nested inside it.
        expect(collapsedCard?.contains(iframe)).toBe(false);
    });
});

describe("SdkTimeline hideWorkDetails", () => {
    test("hides thinking and tool steps while showing a minimal working indicator", async () => {
        const { container } = await mount(
            [
                { ...BASE, id: "u1", kind: "user_message", text: "fix the bug" },
                { ...BASE, id: "r1", kind: "reasoning", text: "secret thought", streaming: true },
                {
                    ...BASE,
                    id: "c1",
                    kind: "command_execution",
                    command: "bun test",
                    status: "running",
                    output: "",
                },
            ],
            undefined,
            { hideWorkDetails: true, working: true },
        );

        expect(container.textContent).toContain("fix the bug");
        expect(container.textContent).not.toContain("secret thought");
        expect(container.textContent).not.toContain("Running command");
        expect(container.textContent).not.toContain("1 step");
        expect(container.querySelector("button[aria-expanded]")).toBeNull();
        const working = container.querySelector('[data-testid="sdk-minimal-working"]');
        expect(working).not.toBeNull();
        expect(working?.textContent).toContain("Working…");
    });

    test("hides completed work groups once the response arrives and keeps html renders", async () => {
        const fetchSettings = (
            window as unknown as {
                happyDOM?: {
                    settings?: {
                        fetch?: {
                            interceptor: {
                                beforeAsyncRequest?: (opts: {
                                    window: { Response: typeof Response };
                                }) => Promise<Response>;
                            } | null;
                        };
                    };
                };
            }
        ).happyDOM?.settings?.fetch;
        if (fetchSettings) {
            fetchSettings.interceptor = {
                beforeAsyncRequest: async ({ window: win }) =>
                    new win.Response("<!doctype html>", {
                        status: 200,
                        headers: { "Content-Type": "text/html" },
                    }),
            };
        }
        cleanups.push(() => {
            if (fetchSettings) fetchSettings.interceptor = null;
        });

        const { container } = await mount(
            [
                { ...BASE, id: "u1", kind: "user_message", text: "show chart" },
                {
                    ...BASE,
                    id: "tc0",
                    kind: "tool_call",
                    toolName: "device_screenshot",
                    status: "completed",
                    outputImages: [{ index: 0, mimeType: "image/png", sizeBytes: 42 }],
                },
                {
                    ...BASE,
                    id: "tc1",
                    kind: "tool_call",
                    toolName: "taskflow/html_render",
                    status: "completed",
                    htmlRender: { renderId: "r-chart", title: "Chart", height: 240 },
                },
                {
                    ...BASE,
                    id: "a1",
                    kind: "assistant_message",
                    text: "Here is your chart.",
                    streaming: false,
                },
            ],
            { htmlRenderSupported: true },
            { hideWorkDetails: true, working: false },
        );

        expect(container.textContent).toContain("show chart");
        expect(container.textContent).toContain("Here is your chart.");
        expect(container.textContent).not.toContain("Worked through");
        expect(container.textContent).not.toContain("device_screenshot");
        expect(container.querySelector('[data-testid="sdk-minimal-working"]')).toBeNull();
        expect(container.querySelector("[data-tool-output-images] img")).not.toBeNull();
        expect(container.querySelector("[data-html-renders]")).not.toBeNull();
    });

    test("hides the minimal working indicator when waiting on user input", async () => {
        const { container } = await mount(
            [{ ...BASE, id: "u1", kind: "user_message", text: "deploy" }],
            undefined,
            {
                hideWorkDetails: true,
                working: true,
                pendingRequests: [
                    {
                        requestId: "req-1",
                        sessionId: "s1",
                        turnId: "turn-1",
                        kind: "user_input",
                        createdAt: "2026-12-18T00:00:01.000Z",
                        questions: [{ id: "q1", question: "Which env?" }],
                    },
                ],
            },
        );

        expect(container.querySelector('[data-testid="sdk-minimal-working"]')).toBeNull();
    });

    test("folded notes hide with work details hidden", async () => {
        const { container } = await mount(
            [note("a1", "Checking."), step("c1"), reply("a2", "Done.")],
            undefined,
            {
                hideWorkDetails: true,
            },
        );
        expect(container.textContent).not.toContain("Checking.");
        expect(container.textContent).toContain("Done.");
    });
});

describe("SdkTimeline notes and replies", () => {
    function setItems(items: SdkTurnItem[]) {
        act(() => {
            const current = useSdkSessionStore.getState().sessions[SESSION_KEY];
            if (!current) throw new Error("missing session");
            useSdkSessionStore.setState({
                sessions: {
                    [SESSION_KEY]: {
                        ...current,
                        itemOrder: items.map((item) => item.id),
                        itemsById: Object.fromEntries(items.map((item) => [item.id, item])),
                    },
                },
            });
        });
    }
    const header = (container: HTMLElement) => {
        const headers = container.querySelectorAll("button[aria-expanded]");
        expect(headers).toHaveLength(1);
        return headers[0] as HTMLElement;
    };
    const markdownWith = (container: HTMLElement, text: string) =>
        Array.from(container.querySelectorAll(".sdk-markdown")).find((el) =>
            el.textContent?.includes(text),
        );

    test("folds a note into the steps around it", async () => {
        const { container } = await mount([
            message("a1", "Checking `foo.ts` first."),
            step("c1"),
            message("a2", "All done."),
        ]);
        expect(container.textContent).not.toContain("Checking foo.ts first.");
        expect(markdownWith(container, "All done.")?.className).toContain("text-foreground");
        expect(header(container).textContent).toContain("Worked through 1 step · 1 command");

        click(header(container));
        const row = container.querySelector("[data-work-note]");
        expect(row?.textContent).toBe("Checking foo.ts first.");
        expect(row?.querySelector(".sdk-markdown")?.className).toContain("text-muted-foreground");
        expect(row?.nextElementSibling?.textContent).toContain("bun test");
    });

    test("a live message shows normally and folds when a step follows", async () => {
        const live = message("a1", "Running the suite…", undefined, true);
        const { container } = await mount([live], undefined, { working: true });
        expect(markdownWith(container, "Running the suite…")?.className).toContain(
            "text-foreground",
        );
        expect(container.querySelector("[data-work-note]")).toBeNull();

        setItems([{ ...live, streaming: false }, step("c1", "running")]);
        expect(container.textContent).not.toContain("Running the suite…");
        expect(header(container).textContent).toContain("Working · 1 step · Running command");
    });

    test("an opened group stays open when a note and a step join it", async () => {
        const { container } = await mount([step("c1"), reply("a9", "Done.")]);
        click(header(container));
        expect(header(container).getAttribute("aria-expanded")).toBe("true");

        setItems([step("c1"), note("a1", "Next one."), step("c2"), reply("a9", "Done.")]);
        expect(header(container).getAttribute("aria-expanded")).toBe("true");
        expect(container.querySelectorAll("[data-work-note]")).toHaveLength(1);

        setItems([
            note("a0", "Older."),
            step("c1"),
            note("a1", "Next one."),
            step("c2"),
            reply("a9", "Done."),
        ]);
        expect(header(container).getAttribute("aria-expanded")).toBe("true");
        expect(container.querySelectorAll("[data-work-note]")).toHaveLength(2);
    });

    test("a reply followed by background work in the same turn stays visible", async () => {
        const { container } = await mount([
            reply("a1", "The subagent is running now."),
            step("c1"),
            reply("a2", "It finished."),
        ]);
        for (const text of ["The subagent is running now.", "It finished."]) {
            expect(markdownWith(container, text)?.className).toContain("text-foreground");
        }
    });

    test("a group with only notes is called Notes", async () => {
        const { container } = await mount([
            note("a1", "Looking around."),
            { ...BASE, id: "r1", kind: "reasoning", text: "hm", streaming: false },
            reply("a2", "Done."),
        ]);
        expect(header(container).textContent).toContain("Notes");
        click(header(container));
        expect(container.querySelector("[data-work-note]")?.textContent).toBe("Looking around.");
    });
});

describe("SdkTimeline key requests", () => {
    const secretRequest = (overrides?: Partial<SdkSecretRequestItem>): SdkSecretRequestItem => ({
        ...BASE,
        id: "secret-1",
        kind: "secret_request",
        label: "OPENAI_API_KEY",
        reason: "Needed.",
        status: "pending",
        ...overrides,
    });
    const rows = (container: HTMLElement) =>
        Array.from(container.querySelectorAll("[data-secret-row]"), (row) => row.textContent);

    test("a settled one is a quiet row", async () => {
        const { container } = await mount([
            secretRequest({ status: "saved", delivery: "sent" }),
            secretRequest({ id: "secret-2", label: "Login", status: "declined" }),
        ]);
        expect(rows(container)).toEqual(["OPENAI_API_KEY · Saved", "Login · Declined"]);
    });

    test("an open one has its card, so no row", async () => {
        const { container } = await mount([secretRequest()]);
        expect(rows(container)).toEqual([]);
    });

    test("a transcript says that it wasn't answered", async () => {
        const { container } = await mount([secretRequest()], undefined, { readOnly: true });
        expect(rows(container)).toEqual(["OPENAI_API_KEY · Not answered"]);
    });

    test("the message with a late answer is a row, not something the owner wrote", async () => {
        const answer = { ...BASE, kind: "secret_answer", requestId: "secret-1" } as const;
        const { container } = await mount([
            { ...answer, id: "m1", label: "OPENAI_API_KEY", answer: "saved" },
            { ...answer, id: "m2", label: "Login", answer: "declined" },
        ]);
        expect(rows(container)).toEqual([
            "Your answer: OPENAI_API_KEY · Saved",
            "Your answer: Login · Declined",
        ]);
    });

    test("rows show with work details hidden, too", async () => {
        const { container } = await mount([secretRequest({ status: "saved" })], undefined, {
            hideWorkDetails: true,
        });
        expect(rows(container)).toEqual(["OPENAI_API_KEY · Saved"]);
    });
});
