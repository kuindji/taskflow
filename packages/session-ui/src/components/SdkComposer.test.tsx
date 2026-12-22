import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MEDIA_LIMITS, MSG, type AttachmentUploadCreatePayload } from "@taskflow/shared";
import type { SdkTransport } from "../types";
import type { UploadFn } from "../media/attachment-drafts";
import type { ComposerAttachmentTarget } from "../media/composer-attachments";
import { SessionMediaContext, type SessionMedia } from "../media/media-context";
import type { MediaItem } from "../media/media-items";
import { SdkComposer } from "./SdkComposer";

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
                    onSendPrompt={() => {}}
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
