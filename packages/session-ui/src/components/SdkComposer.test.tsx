import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
    MEDIA_LIMITS,
    MSG,
    type AttachmentUploadCreatePayload,
    type ChatNotifications,
    type SdkCommand,
} from "@taskflow/shared";
import type { SdkCommandsState } from "../store/sdk-session-store";
import type { SdkTransport } from "../types";
import type { UploadFn } from "../media/attachment-drafts";
import type { ComposerAttachmentTarget } from "../media/composer-attachments";
import { SessionMediaContext, type SessionMedia } from "../media/media-context";
import type { MediaItem } from "../media/media-items";
import { SdkComposer, type SdkComposerProps } from "./SdkComposer";

// @ts-expect-error react act env flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;

afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
});

function pressEscape(textarea: HTMLTextAreaElement, init: KeyboardEventInit = {}) {
    act(() => {
        textarea.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true, ...init }),
        );
    });
}

describe("SdkComposer Escape interrupt", () => {
    test("Escape soft-interrupts once and never escalates to Force Stop", async () => {
        const calls: Array<boolean | undefined> = [];
        const container = document.createElement("div");
        document.body.appendChild(container);
        root = createRoot(container);
        act(() => {
            root?.render(
                <SdkComposer
                    isRunning
                    activeTurnId="turn-1"
                    forceStopDelayMs={10}
                    interruptOnEscape
                    onSendPrompt={() => {}}
                    onInterrupt={(force) => {
                        calls.push(force);
                    }}
                />,
            );
        });
        const textarea = container.querySelector("textarea");
        if (!textarea) throw new Error("no textarea");

        pressEscape(textarea, { isComposing: true });
        expect(calls).toEqual([]);

        pressEscape(textarea);
        expect(calls).toEqual([false]);

        pressEscape(textarea, { repeat: true });
        await act(async () => {
            await Bun.sleep(30);
        });
        // Force Stop is offered now, but only its button may use it.
        expect(container.textContent).toContain("Force Stop");
        pressEscape(textarea);
        expect(calls).toEqual([false]);
    });
});

describe("SdkComposer session options", () => {
    function renderComposer(permissionMode: string) {
        const patches: unknown[] = [];
        const container = document.createElement("div");
        document.body.appendChild(container);
        root = createRoot(container);
        act(() => {
            root?.render(
                <SdkComposer
                    isRunning={false}
                    config={{ model: "opus", permissionMode }}
                    configOptions={{
                        permissionModes: [
                            { value: "default", label: "Default" },
                            { value: "plan", label: "Plan" },
                        ],
                    }}
                    onSendPrompt={() => {}}
                    onInterrupt={() => {}}
                    onSetConfig={(patch) => {
                        patches.push(patch);
                    }}
                />,
            );
        });
        const button = container.querySelector<HTMLButtonElement>(
            "button[aria-label^='Session options']",
        );
        if (!button) throw new Error("no session options button");
        return { button, patches };
    }

    test("options stay behind one button until it is opened", async () => {
        const { button, patches } = renderComposer("default");
        expect(document.querySelector("[role='radiogroup']")).toBeNull();
        expect(button.textContent).not.toContain("Default");
        expect(button.getAttribute("aria-label")).toBe("Session options (permissions: Default)");

        await act(async () => {
            button.click();
            await Promise.resolve();
        });
        const permissionGroup = document.querySelector<HTMLElement>(
            "[role='radiogroup'][aria-label='Permission mode']",
        );
        expect(document.querySelector("[role='radiogroup'][aria-label='Model']")).not.toBeNull();
        if (!permissionGroup) throw new Error("no permission radiogroup");
        const planRadio = Array.from(
            permissionGroup.querySelectorAll<HTMLButtonElement>("[role='radio']"),
        ).find((el) => el.textContent?.trim() === "Plan");
        if (!planRadio) throw new Error("no Plan radio");
        await act(async () => {
            planRadio.click();
            await Promise.resolve();
        });
        expect(patches).toEqual([{ permissionMode: "plan" }]);
    });

    test("notifications: hidden without the prop, else three choices, also as the only option", async () => {
        const chosen: unknown[] = [];
        const container = document.createElement("div");
        document.body.appendChild(container);
        root = createRoot(container);
        const render = (value?: ChatNotifications | null) =>
            act(() => {
                root?.render(
                    <SdkComposer
                        isRunning={false}
                        config={{ model: "opus", effort: "high", permissionMode: "default" }}
                        onSendPrompt={() => {}}
                        onInterrupt={() => {}}
                        notifications={
                            value === undefined
                                ? undefined
                                : { value, onChange: (next) => void chosen.push(next) }
                        }
                    />,
                );
            });
        const optionsButton = () =>
            container.querySelector<HTMLButtonElement>("button[aria-label^='Session options']");
        render();
        expect(optionsButton()).toBeNull();

        render(null);
        await act(async () => optionsButton()?.click());
        // Without `onSetConfig` the others would do nothing.
        expect(document.querySelectorAll("[role='radiogroup']")).toHaveLength(1);
        const radios = () => [
            ...document.querySelectorAll<HTMLButtonElement>(
                "[role='radiogroup'][aria-label='Notifications'] [role='radio']",
            ),
        ];
        const checked = () =>
            radios()
                .filter((radio) => radio.getAttribute("aria-checked") === "true")
                .map((radio) => radio.textContent);
        expect(radios().map((radio) => radio.textContent)).toEqual(["Default", "On", "Off"]);
        expect(checked()).toEqual(["Default"]);
        expect(document.body.textContent).toContain(
            "For your phone. Chats started from this one get the same setting.",
        );
        await act(async () => radios()[1].click());
        await act(async () => radios()[2].click());
        expect(chosen).toEqual(["on", "off"]);

        render("on");
        expect(checked()).toEqual(["On"]);
        await act(async () => radios()[0].click());
        expect(chosen).toEqual(["on", "off", null]);
        render("off");
        expect(checked()).toEqual(["Off"]);
    });

    test("shows the context size above the capsule while idle, and nothing without one", () => {
        const container = document.createElement("div");
        document.body.appendChild(container);
        root = createRoot(container);
        const render = (contextLabel: string | null) =>
            act(() => {
                root?.render(
                    <SdkComposer
                        isRunning={false}
                        contextLabel={contextLabel}
                        onSendPrompt={() => {}}
                        onInterrupt={() => {}}
                    />,
                );
            });
        render("42k / 200k (21%)");
        expect(container.querySelector("[data-composer-context]")?.textContent).toBe(
            "42k / 200k (21%)",
        );
        render(null);
        expect(container.querySelector("[data-composer-context]")).toBeNull();
    });

    test("shows what an idle agent waits for, and the turn's own status during one", () => {
        const container = document.createElement("div");
        document.body.appendChild(container);
        root = createRoot(container);
        const whisper = () =>
            container.querySelector("[data-composer-running-whisper]")?.textContent;
        const show = (isRunning: boolean, waitingLabel: string | null) =>
            act(() =>
                root?.render(
                    <SdkComposer
                        isRunning={isRunning}
                        waitingLabel={waitingLabel}
                        onSendPrompt={() => {}}
                        onInterrupt={() => {}}
                    />,
                ),
            );
        show(false, "Waiting for 1 background command");
        expect(whisper()).toBe("Waiting for 1 background command");
        expect(container.querySelector("button[aria-label='Send']")).not.toBeNull();
        show(true, "Waiting for 1 background command");
        expect(whisper()).toBe("Working…");
        show(false, null);
        expect(whisper()).toBeUndefined();
    });

    test("Plan mode shows on the closed button and marks capsule as plan mode", () => {
        const { button } = renderComposer("plan");
        expect(button.textContent).toContain("Plan");
        expect(document.querySelector("[data-sdk-composer]")?.getAttribute("data-plan-mode")).toBe(
            "true",
        );
    });

    test("capsule smart-swaps Send and Stop cleanly while keeping Send available when typing", () => {
        const sent: string[] = [];
        const container = document.createElement("div");
        document.body.appendChild(container);
        root = createRoot(container);

        // Running with empty draft: Stop replaces Send.
        act(() => {
            root?.render(
                <SdkComposer
                    isRunning
                    activeTurnId="t1"
                    value=""
                    onValueChange={() => {}}
                    onSendPrompt={(text) => {
                        sent.push(text);
                    }}
                    onInterrupt={() => {}}
                />,
            );
        });
        expect(container.querySelector("button[aria-label='Interrupt']")).not.toBeNull();
        expect(container.querySelector("button[aria-label='Send']")).toBeNull();

        // Running with draft text: both Stop and Send are available (matching Enter).
        act(() => {
            root?.render(
                <SdkComposer
                    isRunning
                    activeTurnId="t1"
                    value="Follow-up"
                    onValueChange={() => {}}
                    onSendPrompt={(text) => {
                        sent.push(text);
                    }}
                    onInterrupt={() => {}}
                />,
            );
        });
        expect(container.querySelector("button[aria-label='Interrupt']")).not.toBeNull();
        const sendBtn = container.querySelector<HTMLButtonElement>(
            "button[aria-label='Queue message']",
        );
        expect(sendBtn).not.toBeNull();
        act(() => {
            sendBtn?.click();
        });
        expect(sent).toEqual(["Follow-up"]);
    });

    test("multiline input switches capsule radius state", () => {
        const container = document.createElement("div");
        document.body.appendChild(container);
        root = createRoot(container);
        act(() => {
            root?.render(
                <SdkComposer
                    isRunning={false}
                    value={"Line 1\nLine 2"}
                    onValueChange={() => {}}
                    onSendPrompt={() => {}}
                    onInterrupt={() => {}}
                />,
            );
        });
        expect(container.querySelector("[data-sdk-composer]")?.getAttribute("data-multiline")).toBe(
            "true",
        );
    });
});

describe("SdkComposer image attachments", () => {
    interface Upload {
        url: string;
        body: unknown;
        mimeType: string;
        resolve: () => void;
        reject: (error: Error) => void;
    }

    function fakeTransport() {
        const creates: AttachmentUploadCreatePayload[] = [];
        const discards: unknown[] = [];
        const transport: SdkTransport = {
            sendRequest<TRes>(type: string, payload: unknown): Promise<TRes> {
                if (type === MSG.ATTACHMENT_UPLOAD_CREATE) {
                    creates.push(payload as AttachmentUploadCreatePayload);
                    const response = {
                        attachmentId: `pending-${creates.length}`,
                        url: `/api/media/upload/t${creates.length}`,
                        expiresAt: new Date(Date.now() + 60_000).toISOString(),
                    };
                    return Promise.resolve(response as TRes);
                }
                if (type === MSG.ATTACHMENT_DISCARD) {
                    discards.push(payload);
                    return Promise.resolve(undefined as TRes);
                }
                return Promise.reject(new Error(type));
            },
            subscribeEvents: () => () => {},
        };
        return { transport, creates, discards };
    }

    function fakeUpload() {
        const uploads: Upload[] = [];
        const upload: UploadFn = (url, body, mimeType) =>
            new Promise<void>((resolve, reject) => {
                uploads.push({ url, body, mimeType, resolve, reject });
            });
        return { upload, uploads };
    }

    function mediaValue(overrides: Partial<SessionMedia> = {}): SessionMedia {
        return {
            sessionId: "s1",
            cache: null,
            attachmentsSupported: true,
            htmlRenderSupported: false,
            openViewer: () => {},
            closeViewer: () => {},
            host: {},
            ...overrides,
        };
    }

    interface Setup {
        imageInput?: boolean;
        media?: SessionMedia;
        target?: ComposerAttachmentTarget;
        upload?: UploadFn;
        onSendPrompt?: (text: string, attachments: string[]) => Promise<void> | void;
        value?: string;
        filePathText?: SdkComposerProps["filePathText"];
        onHeldPaths?: SdkComposerProps["onHeldPaths"];
    }

    function setup() {
        const fake = fakeTransport();
        const uploader = fakeUpload();
        const sent: Array<{ text: string; attachments: string[] }> = [];
        const container = document.createElement("div");
        document.body.appendChild(container);
        root = createRoot(container);
        let props: Setup = {};
        const tree = (next: Setup): ReactNode => (
            <SessionMediaContext.Provider value={next.media ?? mediaValue()}>
                <div data-sdk-chat-pane="" tabIndex={-1}>
                    <button type="button" data-testid="timeline-button">
                        timeline
                    </button>
                    <SdkComposer
                        isRunning={false}
                        imageInput={next.imageInput ?? true}
                        attachmentTarget={
                            next.target ?? {
                                transport: fake.transport,
                                sessionId: "s1",
                                origin: "http://backend:1",
                            }
                        }
                        uploadAttachment={next.upload ?? uploader.upload}
                        value={next.value}
                        filePathText={next.filePathText}
                        onHeldPaths={next.onHeldPaths}
                        onSendPrompt={(text, attachments) => {
                            sent.push({ text, attachments });
                            return next.onSendPrompt?.(text, attachments);
                        }}
                        onInterrupt={() => {}}
                    />
                </div>
            </SessionMediaContext.Provider>
        );
        const render = async (patch: Setup = {}) => {
            props = { ...props, ...patch };
            await act(async () => {
                root?.render(tree(props));
                await Bun.sleep(0);
            });
        };
        return { container, fake, uploader, sent, render };
    }

    function png(name = "shot.png", size = 8): File {
        return new File([new Uint8Array(size)], name, { type: "image/png" });
    }

    async function paste(target: Element, files: File[], types: string[] = ["Files"]) {
        const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "clipboardData", { value: { files, types } });
        await act(async () => {
            target.dispatchEvent(event);
            await Bun.sleep(0);
        });
        return event;
    }

    async function settle() {
        await act(async () => {
            await Bun.sleep(0);
        });
    }

    function textarea(container: HTMLElement): HTMLTextAreaElement {
        const element = container.querySelector("textarea");
        if (!element) throw new Error("no textarea");
        return element;
    }

    function sendButton(container: HTMLElement): HTMLButtonElement {
        const button = container.querySelector<HTMLButtonElement>("button[aria-label='Send']");
        if (!button) throw new Error("no send button");
        return button;
    }

    async function pressEnter(element: HTMLTextAreaElement) {
        await act(async () => {
            element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
            await Bun.sleep(0);
        });
    }

    async function setup1(initial: Setup = {}) {
        const env = setup();
        await env.render(initial);
        return env;
    }

    test("pasting a PNG adds a thumbnail and uploads it", async () => {
        const env = await setup1();
        const file = png();
        const event = await paste(textarea(env.container), [file]);
        expect(event.defaultPrevented).toBe(true);
        const img = env.container.querySelector<HTMLImageElement>(
            "[data-composer-attachments] img",
        );
        expect(img?.getAttribute("src")).toStartWith("blob:");
        expect(env.fake.creates).toEqual([
            { sessionId: "s1", name: "shot.png", mimeType: "image/png", sizeBytes: 8 },
        ]);
        expect(env.uploader.uploads).toHaveLength(1);
        expect(env.uploader.uploads[0]?.url).toBe("http://backend:1/api/media/upload/t1");
        expect(env.uploader.uploads[0]?.body).toBe(file);
        expect(env.uploader.uploads[0]?.mimeType).toBe("image/png");
        expect(env.container.querySelector("[role='status']")).not.toBeNull();
    });

    test("a paste works while the composer is blurred and the pane has focus", async () => {
        const env = await setup1();
        const timeline = env.container.querySelector("[data-testid='timeline-button']");
        if (!timeline) throw new Error("no timeline");
        await paste(timeline, [png()]);
        expect(env.uploader.uploads).toHaveLength(1);
        const pane = env.container.querySelector("[data-sdk-chat-pane]");
        if (!pane) throw new Error("no pane");
        await paste(pane, [png("b.png")]);
        expect(env.uploader.uploads).toHaveLength(2);
    });

    test("a text paste is left to the textarea", async () => {
        const env = await setup1();
        const event = await paste(textarea(env.container), []);
        expect(event.defaultPrevented).toBe(false);
        expect(env.fake.creates).toHaveLength(0);
    });

    test("dropping an image on the composer adds it", async () => {
        const env = await setup1();
        const composer = textarea(env.container).closest("[data-sdk-composer]");
        if (!composer) throw new Error("no composer root");
        const drop = new Event("drop", { bubbles: true, cancelable: true });
        Object.defineProperty(drop, "dataTransfer", {
            value: { files: [png()], types: ["Files"] },
        });
        await act(async () => {
            composer.dispatchEvent(drop);
            await Bun.sleep(0);
        });
        expect(drop.defaultPrevented).toBe(true);
        expect(env.uploader.uploads).toHaveLength(1);
    });

    test("Enter with empty text and one ready image sends it, then the drafts clear", async () => {
        const env = await setup1();
        await paste(textarea(env.container), [png()]);
        await act(async () => {
            env.uploader.uploads[0]?.resolve();
            await Bun.sleep(0);
        });
        expect(sendButton(env.container).disabled).toBe(false);
        await pressEnter(textarea(env.container));
        expect(env.sent).toEqual([{ text: "", attachments: ["pending-1"] }]);
        await settle();
        expect(env.container.querySelector("[data-composer-attachments]")).toBeNull();
        // Sent reservations are claimed, never discarded.
        expect(env.fake.discards).toEqual([]);
    });

    test("Send and Enter are blocked while an image uploads", async () => {
        const env = await setup1({ value: "look at this" });
        await paste(textarea(env.container), [png()]);
        expect(sendButton(env.container).disabled).toBe(true);
        await pressEnter(textarea(env.container));
        await act(async () => {
            sendButton(env.container).click();
            await Bun.sleep(0);
        });
        expect(env.sent).toEqual([]);
        await act(async () => {
            env.uploader.uploads[0]?.resolve();
            await Bun.sleep(0);
        });
        await pressEnter(textarea(env.container));
        expect(env.sent).toEqual([{ text: "look at this", attachments: ["pending-1"] }]);
    });

    test("the attach button needs imageInput and attachmentsSupported", async () => {
        const env = await setup1();
        const attach = () => env.container.querySelector("button[aria-label='Attach images']");
        const input = () => env.container.querySelector<HTMLInputElement>("input[type='file']");
        expect(attach()).not.toBeNull();
        expect(input()?.accept).toBe("image/png,image/jpeg,image/gif,image/webp");
        expect(input()?.multiple).toBe(true);

        await env.render({ imageInput: false });
        expect(attach()).toBeNull();
        await paste(textarea(env.container), [png()]);
        expect(env.fake.creates).toHaveLength(0);

        await env.render({
            imageInput: true,
            media: mediaValue({ attachmentsSupported: false }),
        });
        expect(attach()).toBeNull();
        await paste(textarea(env.container), [png()]);
        expect(env.fake.creates).toHaveLength(0);
    });

    test("a changed media origin disposes the drafts", async () => {
        const env = await setup1();
        await paste(textarea(env.container), [png()]);
        await act(async () => {
            env.uploader.uploads[0]?.resolve();
            await Bun.sleep(0);
        });
        expect(env.container.querySelector("[data-composer-attachments]")).not.toBeNull();
        await env.render({
            target: { transport: env.fake.transport, sessionId: "s1", origin: "http://backend:2" },
        });
        expect(env.container.querySelector("[data-composer-attachments]")).toBeNull();
        expect(env.fake.discards).toEqual([{ sessionId: "s1", attachmentIds: ["pending-1"] }]);
        await paste(textarea(env.container), [png()]);
        expect(env.uploader.uploads[1]?.url).toBe("http://backend:2/api/media/upload/t2");
    });

    test("an invalid file shows the validation message", async () => {
        const env = await setup1();
        const input = env.container.querySelector<HTMLInputElement>("input[type='file']");
        if (!input) throw new Error("no file input");
        const text = new File(["hi"], "notes.txt", { type: "text/plain" });
        Object.defineProperty(input, "files", { value: [text], configurable: true });
        await act(async () => {
            input.dispatchEvent(new Event("change", { bubbles: true }));
            await Bun.sleep(0);
        });
        const alert = env.container.querySelector("[data-composer-attachments] [role='alert']");
        expect(alert?.textContent).toBe("notes.txt: PNG, JPEG, GIF or WebP only");
        expect(env.fake.creates).toHaveLength(0);
        expect(env.container.querySelector("[data-composer-attachments] img")).toBeNull();
    });

    const pdf = () => new File(["pdf"], "a b.pdf", { type: "application/pdf" });
    const quotedNames = (files: File[]) => files.map(({ name }) => `'/docs/${name}'`).join(" ");

    test("a file the agent can't take as an image goes in the text as its path", async () => {
        const env = await setup1({ filePathText: quotedNames });
        const input = textarea(env.container);
        await paste(input, [pdf(), png()], ["Files", "text/plain"]);
        expect(input.value).toBe("'/docs/a b.pdf' ");
        expect(document.activeElement).toBe(input);
        expect(env.fake.creates.map(({ name }) => name)).toEqual(["shot.png"]);
        expect(env.container.querySelector("[role='alert']")).toBeNull();

        await act(async () => input.setSelectionRange(0, 0));
        await paste(input, [pdf()]);
        expect(input.value).toBe("'/docs/a b.pdf' '/docs/a b.pdf' ");
        expect(input.selectionStart).toBe("'/docs/a b.pdf' ".length);
    });

    test("a path added while a message goes out is for the next one", async () => {
        let answer = () => {};
        const held: string[] = [];
        const env = await setup1({
            filePathText: quotedNames,
            onHeldPaths: (paths) => held.push(paths),
            onSendPrompt: () => new Promise<void>((resolve) => (answer = resolve)),
        });
        const input = textarea(env.container);
        await paste(input, [pdf()]);
        await pressEnter(input);
        expect(env.sent).toEqual([{ text: "'/docs/a b.pdf'", attachments: [] }]);
        await paste(input, [png("no.svg"), new File(["x"], "next.txt")]);
        expect(input.value).toBe("'/docs/a b.pdf' ");
        expect(held).toEqual(["'/docs/next.txt'"]);
        await act(async () => answer());
        expect(input.value).toBe("");
    });

    test("an image without a path is reported when the agent takes no images", async () => {
        const env = await setup1({ filePathText: () => null, imageInput: false });
        await paste(textarea(env.container), [png()]);
        expect(env.container.querySelector("[role='alert']")?.textContent).toBe(
            "shot.png: can't be attached here",
        );
    });

    test("paths work for an agent that takes no images", async () => {
        const env = await setup1({ filePathText: quotedNames, imageInput: false });
        await paste(textarea(env.container), [png()]);
        expect(textarea(env.container).value).toBe("'/docs/shot.png' ");
        expect(env.container.querySelector("button[aria-label='Attach files']")).not.toBeNull();
    });

    test("a file out of the agent's reach shows the validation message, until the next send", async () => {
        const env = await setup1({ filePathText: () => null });
        const input = textarea(env.container);
        await paste(input, [pdf(), png()]);
        const alert = () => env.container.querySelector("[role='alert']")?.textContent;
        expect(alert()).toBe("a b.pdf: PNG, JPEG, GIF or WebP only");
        await act(async () => {
            env.uploader.uploads[0]?.resolve();
            await Bun.sleep(0);
        });
        await pressEnter(input);
        expect(env.sent).toHaveLength(1);
        expect(alert()).toBeUndefined();
    });

    test("the input keeps the focus through a send, also one by the button", async () => {
        let answer = () => {};
        const env = await setup1({
            onSendPrompt: () => new Promise<void>((resolve) => (answer = resolve)),
        });
        const input = textarea(env.container);
        await paste(input, [png()]);
        await act(async () => {
            env.uploader.uploads[0]?.resolve();
            await Bun.sleep(0);
        });
        await act(async () => sendButton(env.container).click());
        expect(document.activeElement).toBe(input);
        expect(input.readOnly).toBe(true);
        expect(input.disabled).toBe(false);
        await act(async () => answer());
        expect(input.readOnly).toBe(false);
        expect(document.activeElement).toBe(input);
    });

    test("a failed upload shows an error badge that retries", async () => {
        const env = await setup1();
        await paste(textarea(env.container), [png()]);
        await act(async () => {
            env.uploader.uploads[0]?.reject(new Error("Backend is busy, retry"));
            await Bun.sleep(0);
        });
        const retry = env.container.querySelector<HTMLButtonElement>(
            "button[aria-label='Retry upload for shot.png']",
        );
        expect(retry?.title).toBe("Backend is busy, retry");
        await act(async () => {
            retry?.click();
            await Bun.sleep(0);
        });
        expect(env.uploader.uploads).toHaveLength(2);
    });

    test("thumbnails open the viewer over the drafts", async () => {
        const opened: Array<{ items: MediaItem[]; index: number }> = [];
        const env = await setup1({
            media: mediaValue({ openViewer: (items, index) => opened.push({ items, index }) }),
        });
        await paste(textarea(env.container), [png("a.png"), png("b.png")]);
        const preview = env.container.querySelector<HTMLButtonElement>(
            "button[aria-label='Preview b.png']",
        );
        act(() => preview?.click());
        expect(opened).toHaveLength(1);
        expect(opened[0]?.index).toBe(1);
        expect(opened[0]?.items.map((item) => [item.name, item.kind, item.source.kind])).toEqual([
            ["a.png", "image", "local"],
            ["b.png", "image", "local"],
        ]);
    });

    test("object URLs are revoked on remove and unmount", async () => {
        const revoke = spyOn(URL, "revokeObjectURL");
        try {
            const env = await setup1();
            await paste(textarea(env.container), [png("a.png"), png("b.png")]);
            const urls = Array.from(
                env.container.querySelectorAll<HTMLImageElement>("[data-composer-attachments] img"),
            ).map((img) => img.getAttribute("src") ?? "");
            const remove = env.container.querySelector<HTMLButtonElement>(
                "button[aria-label='Remove a.png']",
            );
            act(() => remove?.click());
            expect(revoke.mock.calls.map((call) => call[0])).toEqual(urls.slice(0, 1));
            expect(env.fake.discards).toEqual([{ sessionId: "s1", attachmentIds: ["pending-1"] }]);
            act(() => root?.unmount());
            root = null;
            expect(revoke.mock.calls.map((call) => call[0])).toEqual(urls);
        } finally {
            revoke.mockRestore();
        }
    });

    function deferred() {
        let resolve: () => void = () => {};
        let reject: (error: Error) => void = () => {};
        const promise = new Promise<void>((res, rej) => {
            resolve = res;
            reject = rej;
        });
        return { promise, resolve, reject };
    }

    async function resolveUpload(env: ReturnType<typeof setup>, index: number) {
        await act(async () => {
            env.uploader.uploads[index]?.resolve();
            await Bun.sleep(0);
        });
    }

    function thumbnails(container: HTMLElement): string[] {
        return Array.from(
            container.querySelectorAll<HTMLImageElement>("[data-composer-attachments] img"),
        ).map((img) => img.alt);
    }

    test("Send and Enter wait for an image that is still being downscaled", async () => {
        const decoding: Array<(error: Error) => void> = [];
        const original = globalThis.createImageBitmap;
        globalThis.createImageBitmap = () =>
            new Promise<ImageBitmap>((_resolve, reject) => {
                decoding.push(reject);
            });
        try {
            const env = await setup1({ value: "describe this" });
            expect(sendButton(env.container).disabled).toBe(false);
            await paste(textarea(env.container), [
                png("large.png", MEDIA_LIMITS.maxAttachmentBytes + 1),
            ]);
            expect(decoding).toHaveLength(1);
            expect(sendButton(env.container).disabled).toBe(true);
            await pressEnter(textarea(env.container));
            expect(env.sent).toEqual([]);
            // Undecodable: the original stays, and the drafts reject it as too large.
            await act(async () => {
                decoding[0]?.(new Error("decode"));
                await Bun.sleep(0);
            });
            expect(sendButton(env.container).disabled).toBe(false);
        } finally {
            globalThis.createImageBitmap = original;
        }
    });

    test("an image and plain text pasted together keep the text paste", async () => {
        const env = await setup1();
        const event = await paste(textarea(env.container), [png()], ["Files", "text/plain"]);
        expect(event.defaultPrevented).toBe(false);
        expect(env.uploader.uploads).toHaveLength(1);
    });

    test("an image pasted into a focused answer field is left to it", async () => {
        const env = await setup1();
        const pane = env.container.querySelector("[data-sdk-chat-pane]");
        if (!pane) throw new Error("no pane");
        const answer = document.createElement("input");
        pane.prepend(answer);
        answer.focus();
        expect(document.activeElement).toBe(answer);
        const event = await paste(answer, [png()]);
        expect(event.defaultPrevented).toBe(false);
        expect(env.fake.creates).toHaveLength(0);
    });

    test("an acknowledged send closes a viewer showing the sent drafts", async () => {
        const opened: MediaItem[][] = [];
        const closed: MediaItem[][] = [];
        const revoked: string[] = [];
        const revoke = spyOn(URL, "revokeObjectURL").mockImplementation((url) => {
            // The viewer must be closed before its URLs go.
            if (closed.length === 0) revoked.push(url);
        });
        try {
            const ack = deferred();
            const env = await setup1({
                media: mediaValue({
                    openViewer: (items) => opened.push(items),
                    closeViewer: (items) => closed.push(items),
                }),
                onSendPrompt: () => ack.promise,
            });
            await paste(textarea(env.container), [png("a.png"), png("b.png")]);
            await resolveUpload(env, 0);
            await resolveUpload(env, 1);
            await pressEnter(textarea(env.container));
            const preview = env.container.querySelector<HTMLButtonElement>(
                "button[aria-label='Preview a.png']",
            );
            act(() => preview?.click());
            expect(opened).toHaveLength(1);
            await act(async () => {
                ack.resolve();
                await Bun.sleep(0);
            });
            expect(closed).toEqual([opened[0] ?? []]);
            expect(revoked).toEqual([]);
            expect(revoke).toHaveBeenCalledTimes(2);
        } finally {
            revoke.mockRestore();
        }
    });

    test("unmounting closes a viewer showing the drafts", async () => {
        const opened: MediaItem[][] = [];
        const closed: MediaItem[][] = [];
        const env = await setup1({
            media: mediaValue({
                openViewer: (items) => opened.push(items),
                closeViewer: (items) => closed.push(items),
            }),
        });
        await paste(textarea(env.container), [png("a.png")]);
        act(() =>
            env.container
                .querySelector<HTMLButtonElement>("button[aria-label='Preview a.png']")
                ?.click(),
        );
        act(() => root?.unmount());
        root = null;
        expect(closed).toEqual([opened[0] ?? []]);
    });

    test("a send clears only the drafts it submitted", async () => {
        const ack = deferred();
        const env = await setup1({ onSendPrompt: () => ack.promise });
        await paste(textarea(env.container), [png("a.png")]);
        await resolveUpload(env, 0);
        await pressEnter(textarea(env.container));
        expect(env.sent).toEqual([{ text: "", attachments: ["pending-1"] }]);
        await paste(textarea(env.container), [png("b.png")]);
        await act(async () => {
            ack.resolve();
            await Bun.sleep(0);
        });
        expect(thumbnails(env.container)).toEqual(["b.png"]);
    });

    test("a rejected send keeps the drafts and the text", async () => {
        const ack = deferred();
        const env = await setup1({ onSendPrompt: () => ack.promise });
        act(() => {
            const input = textarea(env.container);
            const setter = Object.getOwnPropertyDescriptor(
                HTMLTextAreaElement.prototype,
                "value",
            )?.set;
            setter?.call(input, "caption");
            input.dispatchEvent(new Event("input", { bubbles: true }));
        });
        await paste(textarea(env.container), [png("a.png")]);
        await resolveUpload(env, 0);
        await pressEnter(textarea(env.container));
        expect(env.sent).toEqual([{ text: "caption", attachments: ["pending-1"] }]);
        await act(async () => {
            ack.reject(new Error("offline"));
            await Bun.sleep(0);
        });
        expect(thumbnails(env.container)).toEqual(["a.png"]);
        expect(textarea(env.container).value).toBe("caption");
        expect(sendButton(env.container).disabled).toBe(false);
        expect(env.fake.discards).toEqual([]);
    });

    test("drafts can't be removed while their send is pending", async () => {
        const ack = deferred();
        const env = await setup1({ onSendPrompt: () => ack.promise });
        await paste(textarea(env.container), [png("a.png")]);
        await resolveUpload(env, 0);
        await pressEnter(textarea(env.container));
        expect(env.sent).toEqual([{ text: "", attachments: ["pending-1"] }]);
        const remove = () =>
            env.container.querySelector<HTMLButtonElement>("button[aria-label='Remove a.png']");
        expect(remove()?.disabled).toBe(true);
        act(() => remove()?.click());
        expect(env.fake.discards).toEqual([]);
        expect(thumbnails(env.container)).toEqual(["a.png"]);
        await act(async () => {
            ack.reject(new Error("offline"));
            await Bun.sleep(0);
        });
        expect(remove()?.disabled).toBe(false);
        act(() => remove()?.click());
        expect(env.fake.discards).toEqual([{ sessionId: "s1", attachmentIds: ["pending-1"] }]);
        expect(thumbnails(env.container)).toEqual([]);
    });

    test("a validation error raised while a send is pending outlives its success", async () => {
        const ack = deferred();
        const env = await setup1({ value: "hello", onSendPrompt: () => ack.promise });
        await pressEnter(textarea(env.container));
        expect(env.sent).toHaveLength(1);
        const input = env.container.querySelector<HTMLInputElement>("input[type='file']");
        if (!input) throw new Error("no file input");
        const text = new File(["hi"], "notes.txt", { type: "text/plain" });
        Object.defineProperty(input, "files", { value: [text], configurable: true });
        await act(async () => {
            input.dispatchEvent(new Event("change", { bubbles: true }));
            await Bun.sleep(0);
        });
        const alert = () =>
            env.container.querySelector("[data-composer-attachments] [role='alert']");
        expect(alert()?.textContent).toBe("notes.txt: PNG, JPEG, GIF or WebP only");
        await act(async () => {
            ack.resolve();
            await Bun.sleep(0);
        });
        expect(alert()?.textContent).toBe("notes.txt: PNG, JPEG, GIF or WebP only");
    });
});

describe("SdkComposer queue, steer, resume, and edit controls", () => {
    test("shows Resume when idle + held + empty draft, Steer when followUpBehavior is steer, and inverts on Mod+Enter", async () => {
        const container = document.createElement("div");
        document.body.appendChild(container);
        root = createRoot(container);

        let resumed = 0;
        let promoted = 0;
        const sends: Array<{ text: string; mode?: string; promote?: boolean }> = [];
        const isMac = /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
        const modKey = isMac ? { metaKey: true } : { ctrlKey: true };

        // Idle + held + empty draft -> Resume button
        act(() => {
            root?.render(
                <SdkComposer
                    isRunning={false}
                    queueHeld
                    hasQueuedPrompts
                    value=""
                    onValueChange={() => {}}
                    onResumeQueue={() => {
                        resumed += 1;
                    }}
                    onSendPrompt={() => {}}
                    onInterrupt={() => {}}
                />,
            );
        });
        const resumeBtn = container.querySelector<HTMLButtonElement>(
            "button[aria-label='Resume queue']",
        );
        expect(resumeBtn).not.toBeNull();
        await act(async () => {
            resumeBtn?.click();
        });
        expect(resumed).toBe(1);

        // Running + canSteer + followUpBehavior="steer" -> Steer button; Mod+Enter queues
        act(() => {
            root?.render(
                <SdkComposer
                    isRunning
                    activeTurnId="t1"
                    canSteer
                    followUpBehavior="steer"
                    hasQueuedPrompts
                    value="Adjust approach"
                    onValueChange={() => {}}
                    onPromoteFirstQueued={() => {
                        promoted += 1;
                    }}
                    onSendPrompt={(text, _ids, opts) => {
                        sends.push({ text, mode: opts?.mode, promote: opts?.promote });
                    }}
                    onInterrupt={() => {}}
                />,
            );
        });
        expect(container.querySelector("button[aria-label='Steer']")).not.toBeNull();
        const textarea = container.querySelector<HTMLTextAreaElement>(
            "textarea[aria-label='Prompt input']",
        );
        if (!textarea) throw new Error("missing textarea");
        await act(async () => {
            textarea.dispatchEvent(
                new KeyboardEvent("keydown", { key: "Enter", ...modKey, bubbles: true }),
            );
        });
        expect(sends).toEqual([{ text: "Adjust approach", mode: "queue", promote: undefined }]);

        // Mod+Shift+Enter promotes first queued message
        await act(async () => {
            textarea.dispatchEvent(
                new KeyboardEvent("keydown", {
                    key: "Enter",
                    ...modKey,
                    shiftKey: true,
                    bubbles: true,
                }),
            );
        });
        expect(promoted).toBe(1);

        // Editing mode: Escape cancels edit instead of interrupting running turn
        let cancelledEdit = 0;
        let saved = () => {};
        let interrupted = 0;
        act(() => {
            root?.render(
                <SdkComposer
                    isRunning
                    activeTurnId="t1"
                    interruptOnEscape
                    editingQueued={{ promptId: "q1", existingAttachments: [] }}
                    value="Edited text"
                    onValueChange={() => {}}
                    onCancelEditingQueued={() => {
                        cancelledEdit += 1;
                    }}
                    onSendPrompt={() => new Promise<void>((resolve) => (saved = resolve))}
                    onInterrupt={() => {
                        interrupted += 1;
                    }}
                />,
            );
        });
        expect(container.querySelector("button[aria-label='Save queued message']")).not.toBeNull();
        expect(container.querySelector("[data-testid='sdk-composer-editing-bar']")).not.toBeNull();
        pressEscape(textarea);
        expect(cancelledEdit).toBe(1);
        expect(interrupted).toBe(0);

        // While the edit is being saved it can't be cancelled: the save may fail.
        await act(async () =>
            container
                .querySelector<HTMLButtonElement>("button[aria-label='Save queued message']")
                ?.click(),
        );
        pressEscape(textarea);
        expect(cancelledEdit).toBe(1);
        await act(async () => saved());
        pressEscape(textarea);
        expect(cancelledEdit).toBe(2);
    });

    test("does not offer Save and Send for queued slash commands during an active steerable turn", async () => {
        const container = document.createElement("div");
        document.body.appendChild(container);
        root = createRoot(container);

        const sends: Array<{ text: string; promote?: boolean }> = [];
        const isMac = /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
        const modKey = isMac ? { metaKey: true } : { ctrlKey: true };

        act(() => {
            root?.render(
                <SdkComposer
                    isRunning
                    activeTurnId="t1"
                    canSteer
                    editingQueued={{ promptId: "q-slash", existingAttachments: [] }}
                    value="/compact"
                    onValueChange={() => {}}
                    onSendPrompt={(text, _ids, opts) => {
                        sends.push({ text, promote: opts?.promote });
                    }}
                    onInterrupt={() => {}}
                />,
            );
        });

        const saveBtn = container.querySelector<HTMLButtonElement>(
            "button[aria-label='Save queued message']",
        );
        expect(saveBtn?.getAttribute("title")).toBe("Save edit (Enter)");

        const textarea = container.querySelector<HTMLTextAreaElement>(
            "textarea[aria-label='Prompt input']",
        );
        if (!textarea) throw new Error("missing textarea");
        await act(async () => {
            textarea.dispatchEvent(
                new KeyboardEvent("keydown", { key: "Enter", ...modKey, bubbles: true }),
            );
        });
        expect(sends).toEqual([{ text: "/compact", promote: undefined }]);
    });

    test("disables image attachment inputs while a queued edit Save is in flight", async () => {
        const container = document.createElement("div");
        document.body.appendChild(container);
        root = createRoot(container);

        let resolveSave!: () => void;
        const stubTransport: SdkTransport = {
            sendRequest: async <T,>() => ({}) as T,
            subscribeEvents: () => () => {},
        };
        const stubMedia: SessionMedia = {
            sessionId: "s1",
            cache: null,
            attachmentsSupported: true,
            htmlRenderSupported: false,
            openViewer: () => {},
            closeViewer: () => {},
            host: {},
        };
        act(() => {
            root?.render(
                <SessionMediaContext.Provider value={stubMedia}>
                    <SdkComposer
                        isRunning
                        activeTurnId="t1"
                        imageInput
                        attachmentTarget={{
                            sessionId: "s1",
                            origin: "http://localhost",
                            transport: stubTransport,
                        }}
                        uploadAttachment={async () => {}}
                        editingQueued={{
                            promptId: "q1",
                            promptRevision: 1,
                            existingAttachments: [],
                        }}
                        value="edited"
                        onValueChange={() => {}}
                        onSendPrompt={() =>
                            new Promise<void>((resolve) => {
                                resolveSave = resolve;
                            })
                        }
                        onInterrupt={() => {}}
                    />
                </SessionMediaContext.Provider>,
            );
        });

        const attachBtn = () =>
            container.querySelector<HTMLButtonElement>("button[aria-label='Attach images']");
        expect(attachBtn()?.disabled).toBe(false);

        const textarea = container.querySelector<HTMLTextAreaElement>(
            "textarea[aria-label='Prompt input']",
        );
        act(() => {
            textarea?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        });
        expect(attachBtn()?.disabled).toBe(true);

        await act(async () => {
            resolveSave();
            await Bun.sleep(0);
        });
        expect(attachBtn()?.disabled).toBe(false);
    });
});

describe("SdkComposer slash menu", () => {
    const COMMANDS: SdkCommand[] = [
        {
            name: "compact",
            description: "Summarize the conversation",
            argumentHint: "<instructions>",
            kind: "command",
        },
        { name: "context", description: "Show context use", kind: "command" },
        { name: "usage", description: "", aliases: ["cost"], kind: "command" },
        { name: "unslop", description: "Cut AI tells", kind: "skill" },
    ];
    const READY: SdkCommandsState = { status: "ready", commands: COMMANDS };

    async function renderMenu(props: Partial<SdkComposerProps> = {}) {
        const sent: Array<{ text: string; mode?: string }> = [];
        const interrupts: Array<boolean | undefined> = [];
        const needed = { count: 0 };
        const container = document.createElement("div");
        document.body.appendChild(container);
        root = createRoot(container);
        // Awaited acts: the popover positions itself a microtask later.
        const render = (next: Partial<SdkComposerProps> = {}) =>
            act(async () => {
                root?.render(
                    <SdkComposer
                        isRunning={false}
                        interruptOnEscape
                        commands={READY}
                        // A new function every render: that alone must not count as an opening.
                        onCommandsNeeded={() => {
                            needed.count += 1;
                        }}
                        onSendPrompt={(text, _attachments, options) => {
                            sent.push({ text, mode: options?.mode });
                        }}
                        onInterrupt={(force) => {
                            interrupts.push(force);
                        }}
                        {...props}
                        {...next}
                    />,
                );
            });
        await render();
        const textarea = container.querySelector("textarea");
        if (!textarea) throw new Error("no textarea");
        await act(async () => textarea.focus());

        const type = (value: string, caret = value.length) =>
            act(async () => {
                Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
                    textarea,
                    value,
                );
                textarea.setSelectionRange(caret, caret);
                textarea.dispatchEvent(new Event("input", { bubbles: true }));
            });
        const moveCaret = (caret: number) =>
            act(async () => {
                textarea.setSelectionRange(caret, caret);
                textarea.dispatchEvent(new KeyboardEvent("keyup", { key: "Home", bubbles: true }));
            });
        /** Returns whether the composer took the key (prevented its default). */
        const press = async (key: string, init: KeyboardEventInit = {}) => {
            const event = new KeyboardEvent("keydown", {
                key,
                bubbles: true,
                cancelable: true,
                ...init,
            });
            await act(async () => {
                textarea.dispatchEvent(event);
                await Bun.sleep(0);
            });
            return event.defaultPrevented;
        };
        return { textarea, sent, interrupts, needed, render, type, press, moveCaret };
    }

    const reel = () => document.querySelector<HTMLElement>("[aria-label='Previous messages']");
    const olderThanInput = () =>
        Array.from(reel()?.querySelectorAll("[aria-selected='false']") ?? [], (o) => o.textContent);
    const RECALLABLE = { getRecallable: () => ["Go ahead", "Check\nthe build", "First"] };

    test("Up brings the newest message into the input and Enter sends it", async () => {
        const { textarea, sent, press } = await renderMenu(RECALLABLE);
        expect(reel()).toBeNull();
        expect(await press("ArrowUp")).toBe(true);
        expect(textarea.value).toBe("Go ahead");
        expect(textarea.selectionStart).toBe(8);
        expect(document.activeElement).toBe(textarea);
        expect(olderThanInput()).toEqual(["Check\nthe build", "First"]);
        await press("Enter");
        expect(sent.map((item) => item.text)).toEqual(["Go ahead"]);
        expect(textarea.value).toBe("");
    });

    test("Up and Down step through the messages; Down past the newest empties the input", async () => {
        const { textarea, press } = await renderMenu(RECALLABLE);
        for (const shown of ["Go ahead", "Check\nthe build", "First", "First"]) {
            expect(await press("ArrowUp")).toBe(true);
            expect(textarea.value).toBe(shown);
        }
        for (const shown of ["Check\nthe build", "Go ahead", ""]) {
            expect(await press("ArrowDown")).toBe(true);
            expect(textarea.value).toBe(shown);
        }
        expect(await press("ArrowDown")).toBe(false);
    });

    test("Escape puts the message away, held or not, and only the next one interrupts", async () => {
        const { textarea, interrupts, press } = await renderMenu({
            ...RECALLABLE,
            isRunning: true,
            activeTurnId: "t1",
        });
        await press("ArrowUp");
        expect(await press("Escape")).toBe(true);
        expect(textarea.value).toBe("");
        await press("Escape", { repeat: true });
        await press("ArrowUp");
        await press("Escape", { shiftKey: true });
        expect(textarea.value).toBe("");
        expect(interrupts).toEqual([]);
        await press("Escape");
        expect(interrupts).toEqual([false]);
    });

    test("browsing is no draft; editing makes it one and closes the reel", async () => {
        const drafts: string[] = [];
        const { textarea, press, type, render } = await renderMenu({
            ...RECALLABLE,
            value: "",
            onValueChange: (next) => drafts.push(next),
        });
        await press("ArrowUp");
        await press("ArrowUp");
        await press("Escape");
        await press("ArrowUp");
        expect(drafts).toEqual([]);
        await type("Go ahead now");
        expect(drafts).toEqual(["Go ahead now"]);
        await render({ value: "Go ahead now" });
        expect(textarea.value).toBe("Go ahead now");
        expect(await press("ArrowUp")).toBe(false);
        expect(textarea.value).toBe("Go ahead now");
    });

    test("a draft from another device replaces the message", async () => {
        const { textarea, press, render } = await renderMenu({
            ...RECALLABLE,
            value: "",
            onValueChange: () => {},
        });
        await press("ArrowUp");
        await render({ value: "From the phone" });
        expect(textarea.value).toBe("From the phone");
        await render({ value: "" });
        expect(textarea.value).toBe("");
    });

    test("a failed send leaves the message in the input", async () => {
        const { textarea, press } = await renderMenu({
            ...RECALLABLE,
            onSendPrompt: () => Promise.reject(new Error("offline")),
        });
        await press("ArrowUp");
        await press("Enter");
        expect(textarea.value).toBe("Go ahead");
    });

    test("a command brought back doesn't open the / menu", async () => {
        const { textarea, sent, press } = await renderMenu({
            getRecallable: () => ["/compact", "First"],
        });
        await press("ArrowUp");
        expect(listbox()).toBe(reel());
        await press("ArrowUp");
        expect(textarea.value).toBe("First");
        await press("ArrowDown");
        await press("Enter");
        expect(sent.map((item) => item.text)).toEqual(["/compact"]);
    });

    test("a click on an older message brings it in", async () => {
        const { textarea, sent, press } = await renderMenu(RECALLABLE);
        await press("ArrowUp");
        const first = Array.from(document.querySelectorAll<HTMLElement>("[role='option']")).at(-1);
        await act(async () => first?.click());
        expect(textarea.value).toBe("First");
        expect(olderThanInput()).toEqual([]);
        expect(sent).toEqual([]);
    });

    test("Up stays an ordinary key with a modifier, with text and with nothing to bring back", async () => {
        const { textarea, press, type, render } = await renderMenu(RECALLABLE);
        expect(await press("ArrowUp", { shiftKey: true })).toBe(false);
        await type("Typed");
        expect(await press("ArrowUp")).toBe(false);
        await type("");
        await render({
            editingQueued: { promptId: "q1", promptRevision: 1, existingAttachments: [] },
        });
        expect(await press("ArrowUp")).toBe(false);
        await render({ editingQueued: null, getRecallable: () => [] });
        expect(await press("ArrowUp")).toBe(false);
        expect(textarea.value).toBe("");
        expect(reel()).toBeNull();
    });

    const listbox = () => document.querySelector<HTMLElement>("[role='listbox']");
    const options = () =>
        Array.from(document.querySelectorAll<HTMLElement>("[role='listbox'] [role='option']"));
    const names = () => options().map((o) => o.getAttribute("data-command"));
    const activeName = (textarea: HTMLTextAreaElement) => {
        const id = textarea.getAttribute("aria-activedescendant");
        const active = id ? document.getElementById(id) : null;
        const selected = options().filter((o) => o.getAttribute("aria-selected") === "true");
        expect(selected).toEqual(active ? [active] : []);
        return active?.getAttribute("data-command") ?? null;
    };

    test("typing / opens the list and asks for commands once; more letters only filter", async () => {
        const { needed, type, textarea } = await renderMenu();
        expect(listbox()).toBeNull();
        await type("/");
        expect(names()).toEqual(["compact", "context", "usage", "unslop"]);
        expect(listbox()?.textContent).toContain("Commands");
        expect(listbox()?.textContent).toContain("Skills");
        expect(listbox()?.textContent).toContain("<instructions>");
        expect(listbox()?.textContent).toContain("Summarize the conversation");
        expect(textarea.getAttribute("aria-controls")).toBe(listbox()?.id ?? "missing");
        await type("/co");
        await type("/com");
        expect(names()).toEqual(["compact"]);
        expect(needed.count).toBe(1);

        await type("");
        expect(listbox()).toBeNull();
        await type("/");
        expect(needed.count).toBe(2);
    });

    test("the first load shows a loading row", async () => {
        const { render, type } = await renderMenu({ commands: undefined });
        await type("/");
        await render({ commands: { status: "loading", commands: [] } });
        expect(document.body.textContent).toContain("Loading commands…");
        await render({ commands: { status: "loading", commands: COMMANDS } });
        expect(document.body.textContent).not.toContain("Loading commands…");
        expect(names()).toHaveLength(4);
    });

    test("Enter sends as typed while the list is still loading", async () => {
        const { type, press, sent } = await renderMenu({
            commands: { status: "loading", commands: [] },
        });
        await type("/co");
        await press("Enter");
        expect(sent.map((s) => s.text)).toEqual(["/co"]);
    });

    test("a failed load, an empty list, no match, a path and a closed session show no menu", async () => {
        const { render, type } = await renderMenu({ commands: { status: "failed", commands: [] } });
        await type("/");
        expect(listbox()).toBeNull();
        await render({ commands: { status: "ready", commands: [] } });
        expect(listbox()).toBeNull();
        expect(document.body.textContent).not.toContain("Loading commands…");
        await render({ commands: READY });
        expect(listbox()).not.toBeNull();
        await type("/zzz");
        expect(listbox()).toBeNull();
        await type("/Users/me/x");
        expect(listbox()).toBeNull();
        await type("/");
        expect(listbox()).not.toBeNull();
        await render({ commands: READY, disabled: true });
        expect(listbox()).toBeNull();
    });

    test("the menu follows the caret and the focus", async () => {
        const { type, textarea, moveCaret } = await renderMenu();
        await type("/compact now", 4);
        expect(listbox()).not.toBeNull();
        await moveCaret(12);
        expect(listbox()).toBeNull();
        await moveCaret(2);
        expect(listbox()).not.toBeNull();
        await act(async () => textarea.blur());
        expect(listbox()).toBeNull();
    });

    test("selecting text closes the menu until the caret is back in the word", async () => {
        const { type, textarea, moveCaret } = await renderMenu();
        await type("/co");
        await act(async () => {
            textarea.setSelectionRange(1, 3);
            textarea.dispatchEvent(new KeyboardEvent("keyup", { key: "Shift", bubbles: true }));
        });
        expect(listbox()).toBeNull();
        await moveCaret(3);
        expect(listbox()).not.toBeNull();
    });

    test("a reopened menu starts at the first command", async () => {
        const { type, press, textarea } = await renderMenu();
        await type("/");
        await press("ArrowDown");
        expect(activeName(textarea)).toBe("context");
        await act(async () => textarea.blur());
        await act(async () => textarea.focus());
        expect(activeName(textarea)).toBe("compact");

        await press("ArrowDown");
        await type("/zzz");
        await type("/");
        expect(activeName(textarea)).toBe("compact");
    });

    test("text the host puts in the draft doesn't open the menu", async () => {
        const { render } = await renderMenu({ value: "/", onValueChange: () => {} });
        expect(listbox()).toBeNull();
        await render({ value: "/compact now" });
        expect(listbox()).toBeNull();
    });

    test("a composer that opens with an unsent text has the caret at its end", async () => {
        // Browsers put it before the text, the test DOM doesn't.
        const setSelection = spyOn(HTMLTextAreaElement.prototype, "setSelectionRange");
        try {
            await renderMenu({ value: "go on" });
            expect(setSelection.mock.calls).toEqual([[5, 5]]);
        } finally {
            setSelection.mockRestore();
        }
    });

    test("a text from another device leaves the caret where the owner types", async () => {
        const { textarea, render, type, moveCaret } = await renderMenu({ value: "" });
        const caret = () => [textarea.selectionStart, textarea.selectionEnd];
        const arrive = async (value: string) => {
            // As browsers do it: a new value moves the caret to the end.
            await render({ value });
            expect(textarea.value).toBe(value);
        };
        await render({ value: "mine" });
        await type("mine");
        await arrive("mine\n\ntheirs");
        expect(caret()).toEqual([4, 4]);
        await moveCaret(2);
        await arrive("mine\n\ntheirs too");
        expect(caret()).toEqual([2, 2]);
        await moveCaret(textarea.value.length);
        await arrive("mine\n\ntheirs too, and on");
        expect(caret()).toEqual([24, 24]);
    });

    test("Down and Up move over commands, skip headings, stop at the ends and scroll", async () => {
        const scrolled: Array<string | null> = [];
        const spy = spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(function (
            this: HTMLElement,
        ) {
            scrolled.push(this.getAttribute("data-command"));
        });
        try {
            const { type, press, textarea } = await renderMenu();
            await type("/");
            expect(activeName(textarea)).toBe("compact");
            expect(await press("ArrowUp")).toBe(true);
            expect(activeName(textarea)).toBe("compact");
            await press("ArrowDown");
            expect(activeName(textarea)).toBe("context");
            await press("ArrowDown");
            await press("ArrowDown");
            expect(activeName(textarea)).toBe("unslop");
            expect(scrolled.at(-1)).toBe("unslop");
            await press("ArrowDown");
            expect(activeName(textarea)).toBe("unslop");
            await press("ArrowUp");
            expect(activeName(textarea)).toBe("usage");
            await type("/c");
            expect(activeName(textarea)).toBe("compact");
        } finally {
            spy.mockRestore();
        }
    });

    test("Enter, Tab and a click put the command in the draft without sending", async () => {
        const { type, press, sent, textarea } = await renderMenu();
        const picked = () => {
            expect(textarea.value).toBe("/compact ");
            expect(textarea.selectionStart).toBe(9);
            expect(document.activeElement).toBe(textarea);
            expect(listbox()).toBeNull();
        };
        await type("/co");
        expect(await press("Enter")).toBe(true);
        picked();
        await type("/co");
        expect(await press("Tab")).toBe(true);
        picked();
        await type("/co");
        const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
        await act(async () => {
            options()[0]?.dispatchEvent(down);
            // React ignores caret changes until the button is up again.
            options()[0]?.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
            options()[0]?.click();
        });
        expect(down.defaultPrevented).toBe(true);
        picked();
        expect(sent).toEqual([]);
    });

    test("holding the key that picked neither sends nor moves the focus", async () => {
        const { type, press, sent, textarea } = await renderMenu();
        for (const key of ["Enter", "Tab"]) {
            await type("/co");
            await press(key);
            expect(await press(key, { repeat: true })).toBe(true);
            // A modifier tapped meanwhile doesn't end the hold.
            await press("Shift");
            expect(await press(key, { repeat: true })).toBe(true);
            expect(textarea.value).toBe("/compact ");
            expect(sent).toEqual([]);
        }
        await press("Enter");
        expect(sent.map((s) => s.text)).toEqual(["/compact"]);
    });

    test("holding an arrow keeps moving the highlight", async () => {
        const { type, press, textarea } = await renderMenu();
        await type("/");
        await press("ArrowDown");
        await press("ArrowDown", { repeat: true });
        expect(activeName(textarea)).toBe("usage");
    });

    test("a refreshed list keeps the highlighted command, or starts over without it", async () => {
        const { type, press, render, textarea } = await renderMenu();
        const [compact, context, usage, unslop] = COMMANDS as [
            SdkCommand,
            SdkCommand,
            SdkCommand,
            SdkCommand,
        ];
        await type("/");
        await press("ArrowDown");
        expect(activeName(textarea)).toBe("context");
        await render({
            commands: { status: "ready", commands: [compact, usage, context, unslop] },
        });
        expect(activeName(textarea)).toBe("context");
        await render({ commands: { status: "ready", commands: [compact, usage, unslop] } });
        expect(activeName(textarea)).toBe("compact");
    });

    test("the highlight passes two commands with one name", async () => {
        const [compact, context] = COMMANDS as [SdkCommand, SdkCommand];
        const { type, press, textarea } = await renderMenu({
            commands: { status: "ready", commands: [compact, compact, context] },
        });
        await type("/");
        await press("ArrowDown");
        await press("ArrowDown");
        expect(activeName(textarea)).toBe("context");
    });

    test("picking keeps the rest of the draft and puts the caret before it", async () => {
        const { type, press, textarea, moveCaret } = await renderMenu();
        await type("/co keep this", 3);
        await press("Tab");
        expect(textarea.value).toBe("/compact keep this");
        expect(textarea.selectionStart).toBe(9);
        // The same text again: only the caret moves.
        await moveCaret(4);
        await press("Tab");
        expect(textarea.value).toBe("/compact keep this");
        expect(textarea.selectionStart).toBe(9);
    });

    test("a full name or alias sends on Enter, wherever the highlight is", async () => {
        const list: SdkCommand[] = [
            ...COMMANDS,
            { name: "compact-all", description: "", kind: "skill" },
        ];
        const { type, press, sent, textarea } = await renderMenu({
            commands: { status: "ready", commands: list },
        });
        await type("/compact");
        await press("Enter");
        await type("/compact");
        await press("ArrowDown");
        expect(activeName(textarea)).toBe("compact-all");
        await press("Enter");
        await type("/cost");
        await press("Enter");
        expect(sent.map((s) => s.text)).toEqual(["/compact", "/compact", "/cost"]);

        await type("/compact");
        await press("ArrowDown");
        await press("Tab");
        expect(textarea.value).toBe("/compact-all ");
        await type("/cost");
        await act(async () => options()[0]?.click());
        expect(textarea.value).toBe("/usage ");
        expect(sent).toHaveLength(3);
    });

    test("a rejected send keeps the menu closed over its error", async () => {
        const { type, press, textarea } = await renderMenu({
            onSendPrompt: () => Promise.reject(new Error("refused")),
        });
        await type("/compact");
        await press("Enter");
        expect(textarea.value).toBe("/compact");
        expect(listbox()).toBeNull();
    });

    test("Escape closes the menu first and interrupts only on the next press", async () => {
        const { type, press, interrupts, textarea } = await renderMenu({
            isRunning: true,
            activeTurnId: "turn-1",
        });
        await type("/co");
        await press("Escape");
        expect(listbox()).toBeNull();
        expect(textarea.value).toBe("/co");
        await press("Escape", { repeat: true });
        expect(interrupts).toEqual([]);
        await type("/com");
        expect(listbox()).toBeNull();
        await press("Escape");
        expect(interrupts).toEqual([false]);

        await type("");
        await type("/");
        expect(listbox()).not.toBeNull();
    });

    test("Escape on the loading row closes it without interrupting", async () => {
        const { type, press, interrupts } = await renderMenu({
            isRunning: true,
            activeTurnId: "turn-1",
            commands: { status: "loading", commands: [] },
        });
        await type("/");
        await press("Escape");
        expect(document.body.textContent).not.toContain("Loading commands…");
        expect(interrupts).toEqual([]);
    });

    test("Escape while editing a queued message closes only the menu", async () => {
        let cancelled = 0;
        const { type, press } = await renderMenu({
            editingQueued: { promptId: "q1", promptRevision: 1, existingAttachments: [] },
            onCancelEditingQueued: () => {
                cancelled += 1;
            },
        });
        await type("/co");
        await press("Escape");
        expect(listbox()).toBeNull();
        // Holding the key down must not go on to drop the edit.
        await press("Escape", { repeat: true });
        expect(cancelled).toBe(0);
        await press("Escape");
        expect(cancelled).toBe(1);
    });

    test("composing keys, Shift+Enter, Shift+Tab and Cmd/Ctrl+Enter act as without a menu", async () => {
        const isMac = /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
        const { type, press, sent, textarea } = await renderMenu();
        await type("/co");
        for (const key of ["Enter", "Tab", "ArrowDown", "Escape"]) {
            expect(await press(key, { isComposing: true })).toBe(false);
            expect(activeName(textarea)).toBe("compact");
        }
        expect(await press("Enter", { shiftKey: true })).toBe(false);
        expect(await press("Tab", { shiftKey: true })).toBe(false);
        expect(textarea.value).toBe("/co");
        expect(activeName(textarea)).toBe("compact");
        expect(sent).toEqual([]);
        await press("Enter", isMac ? { metaKey: true } : { ctrlKey: true });
        expect(sent.map((s) => s.text)).toEqual(["/co"]);
    });

    test("a command sent during a turn is queued", async () => {
        const { type, press, sent } = await renderMenu({
            isRunning: true,
            activeTurnId: "turn-1",
            canSteer: true,
            followUpBehavior: "steer",
        });
        await type("/compact");
        await press("Enter");
        expect(sent).toEqual([{ text: "/compact", mode: "queue" }]);
    });

    test("moving the pointer over a row highlights it", async () => {
        const { type, textarea } = await renderMenu();
        await type("/");
        await act(async () => {
            options()[2]?.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
        });
        expect(activeName(textarea)).toBe("usage");
    });
});
