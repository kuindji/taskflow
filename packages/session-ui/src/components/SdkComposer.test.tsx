import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MSG, type AttachmentUploadCreatePayload } from "@taskflow/shared";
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
        expect(document.querySelector("select")).toBeNull();
        expect(button.textContent).not.toContain("Default");
        expect(button.getAttribute("aria-label")).toBe("Session options (permissions: Default)");

        await act(async () => {
            button.click();
            await Promise.resolve();
        });
        const permission = document.querySelector<HTMLSelectElement>(
            "select[aria-label='Permission mode']",
        );
        expect(document.querySelector("select[aria-label='Model']")).not.toBeNull();
        if (!permission) throw new Error("no permission select");
        act(() => {
            permission.value = "plan";
            permission.dispatchEvent(new Event("change", { bubbles: true }));
        });
        expect(patches).toEqual([{ permissionMode: "plan" }]);
    });

    test("Plan mode shows on the closed button", () => {
        const { button } = renderComposer("plan");
        expect(button.textContent).toContain("Plan");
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
            openViewer: () => {},
            host: {},
            ...overrides,
        };
    }

    interface Setup {
        imageInput?: boolean;
        media?: SessionMedia;
        target?: ComposerAttachmentTarget;
        upload?: UploadFn;
        onSendPrompt?: (text: string, attachments: string[]) => void;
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
                            next.onSendPrompt?.(text, attachments);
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

    async function paste(target: Element, files: File[]) {
        const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "clipboardData", { value: { files, types: ["Files"] } });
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
        const button = Array.from(container.querySelectorAll("button")).find(
            (b) => b.textContent === "Send",
        );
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
});
