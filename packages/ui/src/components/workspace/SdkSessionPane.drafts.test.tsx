import {
    afterAll,
    afterEach,
    beforeAll,
    beforeEach,
    describe,
    expect,
    spyOn,
    test,
} from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
    MEDIA_LIMITS,
    MSG,
    PROTOCOL_VERSION,
    type ChatDraftSavePayload,
    type ChatDraftSaveResponse,
    type RestartView,
    type SdkQueuedPrompt,
    type SdkSessionHistoryPagePayload,
    type SdkSessionHistoryPageResponse,
    type SdkSessionPromptPayload,
    type SdkSessionQueueChangedEvent,
    type SdkSessionQueueEditPayload,
    type SdkSessionSnapshot,
} from "@taskflow/shared";
import { queuedEditImageScope, useSdkSessionStore } from "@taskflow/session-ui";
import { notifyBackendReady } from "@/lib/backend-ready";
import { closeConnection } from "@/lib/connection-registry";
import { composerImages } from "@/lib/draft-images";
import { startDraftPersistence } from "@/lib/draft-persistence";
import { startDraftSync } from "@/lib/draft-sync";
import { flushDrafts } from "@/lib/draft-writes";
import { createFakeImageDb } from "@/lib/fake-image-db";
import { startTestServer, type TestServer } from "@/lib/test-ws-server";
import type { useBackendStore as UseBackendStore } from "@/stores/backend-store";
import {
    installFakeBridge,
    main,
    resetFakeMain,
    uninstallFakeBridge,
} from "@/stores/fake-desktop-bridge";
import { useProjectStore } from "@/stores/project-store";
import { useRestartStore } from "@/stores/restart-store";
import type { Tab } from "@/stores/session-store";
import { useTaskStore } from "@/stores/task-store";
import { useUIStore } from "@/stores/ui-store";
import { SdkSessionPane } from "./SdkSessionPane";

const HINT = "Taskflow is about to restart. Messages will be sent afterwards.";

let backends: typeof UseBackendStore;
let root: Root | null = null;
let disk = createFakeImageDb();
let stopDrafts: () => void = () => {};
const servers = new Map<string, TestServer>();
/** What each subscribe is answered with. */
let snapshotOf: () => SdkSessionSnapshot | Promise<SdkSessionSnapshot> = () => snapshot();
let sendAnswer: () => unknown = () => ({ success: true });
let draftRevision = 0;
let saveAnswer: () => unknown = () => ({ success: true });
/** The older pages by cursor; without one, loading fails. */
let olderPages: Record<
    string,
    SdkSessionHistoryPageResponse | Promise<SdkSessionHistoryPageResponse>
> = {};

const idleView = useRestartStore.getState().view;
const waitingView: RestartView = { ...idleView, phase: "waiting", reason: "update" };

function snapshot(queuedPrompts: SdkQueuedPrompt[] = []): SdkSessionSnapshot {
    return {
        sessionId: "s1",
        generation: "gen-1",
        lastSequence: 1,
        status: "idle",
        activeTurnId: null,
        turns: [],
        items: [],
        pendingRequests: [],
        hasMoreHistory: false,
        imageInput: true,
        queuedPrompts,
    };
}

function queued(): SdkQueuedPrompt {
    return { id: "p1", revision: 1, text: "queued", createdAt: "2026-12-22T00:00:00.000Z" };
}

/** An image as the backend shows it. The first upload of a test is `att-1`. */
function image(id: string) {
    return { id, mimeType: "image/png" as const, sizeBytes: 4, name: `${id}.png` };
}

function said(id: string, text: string, images: string[] = []) {
    const attachments = images.map(image);
    return { id, turnId: "t", createdAt: "", kind: "user_message" as const, text, attachments };
}

function saved({ sessionId, saveId, deviceId, text }: ChatDraftSavePayload): ChatDraftSaveResponse {
    draftRevision += 1;
    return {
        status: "saved",
        draft: {
            sessionId,
            draftId: "d1",
            revision: draftRevision,
            text,
            tooLong: false,
            emptiedAt: 0,
            editedAt: "2026-12-24T10:00:00.000Z",
            editedBy: deviceId,
            listed: false,
            devices: { [deviceId]: { saveId, revision: draftRevision, messageId: null } },
        },
    };
}

function startMachine(id: string): void {
    let uploads = 0;
    const server = startTestServer(id, async (type, payload) => {
        if (type === MSG.SYSTEM_INFO) {
            return {
                protocolVersion: PROTOCOL_VERSION,
                backendUid: id,
                editors: [],
                media: { attachments: true },
            };
        }
        if (type === MSG.PROJECT_LIST) return { projects: [project(id)] };
        if (type === MSG.TASK_LIST) return { tasks: [] };
        if (type === MSG.MASTER_SESSIONS_LIST) return { sessions: [] };
        if (type === MSG.SDK_SESSION_SUBSCRIBE) {
            return { kind: "snapshot", snapshot: await snapshotOf() };
        }
        if (type === MSG.CHAT_DRAFT_LIST) return { drafts: [], unreadable: [] };
        if (type === MSG.CHAT_DRAFT_SAVE) return saved(payload as ChatDraftSavePayload);
        if (type === MSG.SDK_SESSION_PROMPT) return sendAnswer();
        if (type === MSG.SDK_SESSION_QUEUE_EDIT) return saveAnswer();
        if (type === MSG.SDK_SESSION_HISTORY_PAGE) {
            const { cursor } = payload as SdkSessionHistoryPagePayload;
            return olderPages[cursor] ?? new Error("no such page");
        }
        if (type === MSG.ATTACHMENT_UPLOAD_CREATE) {
            return {
                attachmentId: `att-${++uploads}`,
                url: "/api/media/upload/tok",
                expiresAt: new Date(Date.now() + 60_000).toISOString(),
            };
        }
        return {};
    });
    servers.set(id, server);
}

function project(backendId: string) {
    return {
        id: `p-${backendId}`,
        name: "p",
        path: "/repo",
        sessions: [{ id: "s1", type: "claude" as const, label: "Chat", createdAt: "" }],
        attributes: [],
        createdAt: "",
    };
}

const tab: Tab = {
    id: "s1",
    type: "claude",
    label: "Chat",
    sessionId: "s1",
    sessionMode: "sdk",
    sessionState: "live",
};

async function attach(id: string): Promise<void> {
    await act(async () => {
        expect(await backends.getState().attach(id)).toBe(id);
    });
}

async function open(id: string, shownTab = tab, key = ""): Promise<void> {
    act(() => root?.unmount());
    document.body.innerHTML = "";
    const container = document.createElement("div");
    document.body.appendChild(container);
    useTaskStore.setState({ activeTaskId: null });
    useUIStore.setState({ masterWorkspaceActive: false, activeProjectId: `p-${id}` });
    root = createRoot(container);
    await act(async () => {
        root?.render(
            <SdkSessionPane
                key={key}
                tab={shownTab}
                sessionId="s1"
                workspaceKey={`project:p-${id}`}
                workingDir="/repo"
                onClose={() => {}}
            />,
        );
    });
    await wait();
}

async function close(): Promise<void> {
    await act(async () => root?.unmount());
    root = null;
}

async function wait(ms = 40): Promise<void> {
    await act(async () => {
        await Bun.sleep(ms);
    });
}

/** The page is gone; only what is stored is left. */
async function relaunch(): Promise<void> {
    await act(async () => {
        await flushDrafts();
    });
    await close();
    stopDrafts();
    forgetChats();
    stopDrafts = startDraftPersistence({ imageDb: disk.db });
    await wait(5);
}

function forgetChats(): void {
    useSdkSessionStore.setState({
        sessions: {},
        draftsBySession: {},
        draftRevisionsBySession: {},
        queuedEditsBySession: {},
        submittedBySession: {},
        draftSyncBySession: {},
    });
}

function input(): HTMLTextAreaElement {
    const element = document.querySelector("textarea");
    if (!element) throw new Error("no composer");
    return element;
}

const thumbnails = () => document.querySelectorAll("[data-sdk-composer] img").length;
const chats = () => useSdkSessionStore.getState();
const png = (name: string, size = 4) =>
    new File([new Uint8Array(size)], name, { type: "image/png" });

async function paste(file: File): Promise<void> {
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { files: [file], types: [] } });
    await act(async () => {
        input().dispatchEvent(event);
    });
    await wait();
}

async function pressEnter(): Promise<void> {
    await act(async () => {
        input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await wait();
}

function prompts(id: string): SdkSessionPromptPayload[] {
    return (servers.get(id)?.received ?? [])
        .filter(({ type }) => type === MSG.SDK_SESSION_PROMPT)
        .map(({ payload }) => payload as SdkSessionPromptPayload);
}

function savedEdits(): SdkSessionQueueEditPayload[] {
    return (servers.get("local")?.received ?? [])
        .filter(({ type }) => type === MSG.SDK_SESSION_QUEUE_EDIT)
        .map(({ payload }) => payload as SdkSessionQueueEditPayload);
}

function queueChanged(queuedPrompts: SdkQueuedPrompt[]): void {
    const event: SdkSessionQueueChangedEvent = {
        sessionId: "s1",
        generation: "gen-1",
        revision: 2,
        queueHeld: false,
        queuedPrompts,
    };
    servers.get("local")?.broadcast(MSG.SDK_SESSION_QUEUE_CHANGED, event);
}

beforeAll(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    ({ useBackendStore: backends } = await installFakeBridge());
});

afterAll(uninstallFakeBridge);

beforeEach(async () => {
    localStorage.clear();
    disk = createFakeImageDb();
    snapshotOf = () => snapshot();
    sendAnswer = () => ({ success: true });
    saveAnswer = () => ({ success: true });
    olderPages = {};
    main.attachBackend = (id) => {
        const server = servers.get(id);
        if (!server) throw new Error(`no machine ${id}`);
        return Promise.resolve({ ok: true, origin: server.origin });
    };
    main.confirmBackend = (id) => Promise.resolve({ id, merged: false });
    const row = { host: "", instanceId: "main", state: "offline" as const, keepAttached: false };
    backends.setState({
        machines: [
            { ...row, id: "local", displayName: "This machine", isLocal: true },
            { ...row, id: "remote", displayName: "Remote", isLocal: false },
        ],
    });
    startMachine("local");
    startMachine("remote");
    stopDrafts = startDraftPersistence({ imageDb: disk.db });
    await attach("local");
});

afterEach(async () => {
    await close();
    act(() => useRestartStore.setState({ view: idleView }));
    for (const id of servers.keys()) closeConnection(id, "detach");
    await resetFakeMain();
    stopDrafts();
    for (const server of servers.values()) server.stop();
    servers.clear();
    forgetChats();
    useProjectStore.setState({ projects: [] });
    useUIStore.setState({ activeProjectId: null });
    localStorage.clear();
});

describe("unsent messages in the chat", () => {
    test("text and an image are back after a relaunch, and only once they are sent they are gone", async () => {
        await open("local");
        act(() => chats().setDraft("local:s1", "look at this"));
        await paste(png("a.png"));
        expect(thumbnails()).toBe(1);
        await relaunch();
        await open("local");
        expect(input().value).toBe("look at this");
        expect(thumbnails()).toBe(1);

        // Enter does nothing until the restored image is loaded, which a busy machine delays.
        for (let i = 0; i < 25 && prompts("local").length === 0; i++) await pressEnter();
        // Uploaded anew: the first upload belonged to the old page.
        expect(prompts("local")).toMatchObject([{ text: "look at this", attachments: ["att-2"] }]);
        await relaunch();
        await open("local");
        expect(input().value).toBe("");
        expect(thumbnails()).toBe(0);
        expect(disk.names()).toEqual([]);
    });

    test("an image removed in the composer doesn't come back", async () => {
        await open("local");
        await paste(png("a.png"));
        await paste(png("b.png"));
        const remove = document.querySelector<HTMLElement>(
            "[data-sdk-composer] button[aria-label^='Remove']",
        );
        await act(async () => remove?.click());
        await wait();
        expect(disk.names()).toEqual(["b.png"]);
        await relaunch();
        await open("local");
        expect(thumbnails()).toBe(1);
    });

    test("an image that is still being prepared when the chat closes comes back", async () => {
        const original = globalThis.createImageBitmap;
        globalThis.createImageBitmap = () => new Promise(() => {});
        try {
            await open("local");
            await paste(png("big.png", MEDIA_LIMITS.maxAttachmentBytes + 1));
            expect(thumbnails()).toBe(0);
            await relaunch();
        } finally {
            globalThis.createImageBitmap = original;
        }
        expect(
            composerImages("local:s1")
                .list("draft")
                .map(({ file }) => file.name),
        ).toEqual(["big.png"]);
    });

    test("a chat reopened while its message goes out loses the image once it is sent", async () => {
        const { promise, resolve } = Promise.withResolvers<unknown>();
        sendAnswer = () => promise;
        await open("local");
        await paste(png("a.png"));
        await pressEnter();
        expect(prompts("local")).toHaveLength(1);
        await open("local");
        expect(thumbnails()).toBe(1);
        // It is on its way already: it must not go out twice.
        await pressEnter();
        expect(prompts("local")).toHaveLength(1);
        resolve({ success: true });
        await wait();
        expect(thumbnails()).toBe(0);
        expect(disk.names()).toEqual([]);
    });

    test("a restored draft isn't sent before its images are loaded", async () => {
        await open("local");
        act(() => chats().setDraft("local:s1", "look"));
        await paste(png("a.png"));
        const resume = disk.pauseReading();
        await relaunch();
        await open("local");
        await pressEnter();
        expect(prompts("local")).toEqual([]);
        resume();
        await wait();
        await pressEnter();
        expect(prompts("local")).toMatchObject([{ text: "look", attachments: ["att-2"] }]);
    });

    test("a message cut off by the restart is in the queue, not also in the draft", async () => {
        sendAnswer = () => new Promise(() => {});
        await open("local");
        act(() => chats().setDraft("local:s1", "do it "));
        await paste(png("a.png"));
        await pressEnter();
        const clientMessageId = prompts("local")[0]?.clientMessageId;
        expect(clientMessageId).toBeString();
        await relaunch();
        snapshotOf = () =>
            snapshot([{ ...queued(), text: "do it", clientMessageId, deliveryState: "uncertain" }]);
        await open("local");
        expect(input().value).toBe("");
        expect(thumbnails()).toBe(0);
        expect(disk.names()).toEqual([]);
        expect(chats().submittedBySession).toEqual({});
    });

    test("a message that arrived although its answer was lost isn't offered again", async () => {
        sendAnswer = () => new Promise(() => {});
        snapshotOf = () => ({ ...snapshot(), items: [said("u-1", "continue")] });
        await open("local");
        act(() => chats().setDraft("local:s1", "continue"));
        await paste(png("a.png"));
        await pressEnter();
        await relaunch();
        // The same words from before don't count.
        await open("local");
        expect(input().value).toBe("continue");
        await relaunch();
        snapshotOf = () => ({
            ...snapshot(),
            items: [said("u-1", "continue"), said("u-2", "continue", ["att-1"])],
        });
        await open("local");
        expect(input().value).toBe("");
        expect(thumbnails()).toBe(0);
    });

    test("nor when the transcript shows only its beginning", async () => {
        sendAnswer = () => new Promise(() => {});
        await open("local");
        act(() => chats().setDraft("local:s1", "a long log"));
        await pressEnter();
        await relaunch();
        const cut = { ...said("u-1", "a long"), textTruncated: true };
        snapshotOf = () => ({ ...snapshot(), items: [cut] });
        await open("local");
        expect(input().value).toBe("");
    });

    describe("when the chat went on for more than a page since", () => {
        const older = (id: string, text: string, next: string | null) => ({
            items: [said(id, text)],
            nextCursor: next,
            hasMore: next !== null,
        });
        const pagesRead = () =>
            (servers.get("local")?.received ?? []).filter(
                ({ type }) => type === MSG.SDK_SESSION_HISTORY_PAGE,
            ).length;

        async function sendAndMoveOn(before = [said("u-1", "hello")]): Promise<void> {
            sendAnswer = () => new Promise(() => {});
            snapshotOf = () => ({ ...snapshot(), items: before });
            await open("local");
            act(() => chats().setDraft("local:s1", "do it"));
            await pressEnter();
            await relaunch();
            snapshotOf = () => ({
                ...snapshot(),
                items: [said("u-9", "latest")],
                hasMoreHistory: true,
                historyCursor: "9",
            });
        }

        test("a message that arrived isn't offered again", async () => {
            await sendAndMoveOn();
            olderPages = { "9": older("u-8", "later", "8"), "8": older("u-2", "do it", "2") };
            await open("local");
            await wait();
            expect(input().value).toBe("");
            expect(pagesRead()).toBe(2);
        });

        test("nor when it was the chat's first", async () => {
            await sendAndMoveOn([]);
            olderPages = { "9": older("u-8", "later", "8"), "8": older("u-1", "do it", null) };
            await open("local");
            await wait();
            expect(input().value).toBe("");
        });

        test("it can't be sent again while the page loads", async () => {
            await sendAndMoveOn();
            const { promise, resolve } = Promise.withResolvers<SdkSessionHistoryPageResponse>();
            olderPages = { "9": promise };
            await open("local");
            expect(input().value).toBe("do it");
            await pressEnter();
            expect(prompts("local")).toHaveLength(1);
            resolve(older("u-2", "do it", "2"));
            await wait();
            expect(input().value).toBe("");
        });

        test("one that didn't stays the draft, whatever was said before it", async () => {
            await sendAndMoveOn();
            olderPages = { "9": older("u-1", "hello", "1"), "1": older("u-0", "do it", null) };
            await open("local");
            await wait();
            expect(input().value).toBe("do it");
            expect(pagesRead()).toBe(1);
        });

        test("one stays the draft when what it was sent after can't be found", async () => {
            await sendAndMoveOn();
            olderPages = { "9": older("u-0", "do it", null) };
            await open("local");
            await wait();
            expect(input().value).toBe("do it");
        });

        test("one stays the draft when the page can't be read, without trying forever", async () => {
            await sendAndMoveOn();
            await open("local");
            await wait();
            expect(input().value).toBe("do it");
            expect(pagesRead()).toBe(1);
            await pressEnter();
            expect(prompts("local")).toHaveLength(2);
        });

        for (const [name, page, draft] of [
            ["a saved edit that went out isn't offered again", older("p-2", "changed", null), ""],
            ["one that can't be found becomes the draft", undefined, "changed"],
        ] as const) {
            test(name, async () => {
                saveAnswer = () => new Promise(() => {});
                snapshotOf = () => ({ ...snapshot([queued()]), items: [said("u-1", "hello")] });
                await open("local");
                act(() => {
                    chats().beginQueuedEdit("local:s1", queued());
                    chats().updateQueuedEditText("local:s1", "changed");
                });
                await pressEnter();
                await relaunch();
                snapshotOf = () => ({
                    ...snapshot(),
                    items: [said("u-9", "latest")],
                    hasMoreHistory: true,
                    historyCursor: "9",
                });
                if (page)
                    olderPages = { "9": { ...page, items: [said("u-1", "hello"), ...page.items] } };
                await open("local");
                await wait();
                expect(chats().queuedEditsBySession).toEqual({});
                expect(input().value).toBe(draft);
            });
        }
    });

    test("nor when the connection broke before the answer", async () => {
        sendAnswer = () => new Promise(() => {});
        await open("local");
        act(() => chats().setDraft("local:s1", "do it"));
        await paste(png("a.png"));
        await pressEnter();
        snapshotOf = () => ({
            ...snapshot(),
            generation: "gen-2",
            items: [said("u-1", "do it", ["att-1"])],
        });
        servers.get("local")?.drop();
        await wait();
        // Until the chat is back, nobody knows whether it arrived.
        expect(input().value).toBe("do it");
        await wait(1_100);
        expect(input().value).toBe("");
        expect(thumbnails()).toBe(0);
        expect(disk.names()).toEqual([]);
    });

    test("a message the agent refused stays the draft, though it shows in the chat", async () => {
        sendAnswer = () => new Error("refused");
        await open("local");
        act(() => chats().setDraft("local:s1", "do it"));
        await pressEnter();
        await relaunch();
        snapshotOf = () => ({ ...snapshot(), items: [said("u-1", "do it")] });
        await open("local");
        expect(input().value).toBe("do it");
    });

    test("a message the backend never got stays the draft", async () => {
        sendAnswer = () => new Promise(() => {});
        await open("local");
        act(() => chats().setDraft("local:s1", "do it"));
        await pressEnter();
        await relaunch();
        snapshotOf = () => snapshot([queued()]);
        await open("local");
        expect(input().value).toBe("do it");
    });

    test("an image the message can't take is refused and not kept", async () => {
        await open("local");
        await paste(new File(["x"], "a.bmp", { type: "image/bmp" }));
        expect(document.body.textContent).toContain("PNG, JPEG, GIF or WebP only");
        expect(disk.names()).toEqual([]);
    });
});

describe("a restored queued edit", () => {
    async function editAndRelaunch(text: string): Promise<void> {
        snapshotOf = () => snapshot([queued()]);
        await open("local");
        await act(async () => {
            chats().beginQueuedEdit("local:s1", queued());
            chats().updateQueuedEditText("local:s1", text);
        });
        await wait();
        await paste(png("edit.png"));
        await relaunch();
    }

    test("waits for the first snapshot and stays open when its row is there", async () => {
        await editAndRelaunch("queued, changed");
        const { promise, resolve } = Promise.withResolvers<SdkSessionSnapshot>();
        snapshotOf = () => promise;
        await open("local");
        expect(chats().queuedEditsBySession["local:s1"]?.text).toBe("queued, changed");
        resolve(snapshot([queued()]));
        await wait();
        expect(input().value).toBe("queued, changed");
        expect(input().placeholder).toBe("Edit queued message…");
        expect(thumbnails()).toBe(1);
        expect(chats().queuedEditsBySession["local:s1"]?.restored).toBe(false);
    });

    for (const [name, shown, images, draft] of [
        [
            "isn't taken for sent when the chat shows only what the old one has, too",
            "a log",
            0,
            true,
        ],
        [
            "is taken for sent when the text in the chat is only in the new one",
            "a log: new",
            0,
            false,
        ],
        ["is taken for sent when the image in the chat is only in the new one", "a log", 1, false],
    ] as const) {
        test(name, async () => {
            const row = { ...queued(), text: "a log: old end" };
            saveAnswer = () => new Promise(() => {});
            snapshotOf = () => snapshot([row]);
            await open("local");
            act(() => {
                chats().beginQueuedEdit("local:s1", row);
                chats().updateQueuedEditText("local:s1", "a log: new end");
            });
            await wait();
            if (images > 0) await paste(png("a.png"));
            await pressEnter();
            await relaunch();
            const cut = {
                ...said("u-1", shown, images > 0 ? ["att-1"] : []),
                textTruncated: true,
            };
            snapshotOf = () => ({ ...snapshot(), items: [cut] });
            await open("local");
            expect(chats().queuedEditsBySession).toEqual({});
            expect(input().value).toBe(draft ? "a log: new end" : "");
        });
    }

    test("becomes the draft, with its images, when the row is gone", async () => {
        chats().setDraft("local:s1", "my draft");
        await editAndRelaunch("queued, changed");
        const { promise, resolve } = Promise.withResolvers<SdkSessionSnapshot>();
        snapshotOf = () => promise;
        await open("local");
        resolve(snapshot());
        await wait();
        expect(chats().queuedEditsBySession).toEqual({});
        expect(input().value).toBe("my draft\n\nqueued, changed");
        expect(thumbnails()).toBe(1);
        expect(composerImages("local:s1").list(queuedEditImageScope("p1"))).toEqual([]);
        await relaunch();
        expect(chats().draftsBySession["local:s1"]).toBe("my draft\n\nqueued, changed");
    });

    test("can still be saved when the message was changed elsewhere", async () => {
        await editAndRelaunch("mine");
        snapshotOf = () => snapshot([{ ...queued(), revision: 2, text: "theirs" }]);
        await open("local");
        expect(input().value).toBe("mine");
        expect(document.body.textContent).toContain("This queued message was changed elsewhere.");
        await pressEnter();
        expect(savedEdits()).toMatchObject([{ text: "mine", expectedRevision: 2 }]);
    });

    test("takes no image while a save from before is open", async () => {
        const { promise, resolve } = Promise.withResolvers<unknown>();
        saveAnswer = () => promise;
        snapshotOf = () => snapshot([queued()]);
        await open("local");
        await act(async () => {
            chats().beginQueuedEdit("local:s1", queued());
            chats().updateQueuedEditText("local:s1", "changed");
        });
        await wait();
        await pressEnter();
        await open("local");
        await paste(png("late.png"));
        // It would go with the edit once the save is confirmed.
        expect(disk.names()).toEqual([]);
        resolve({ success: true });
        await wait();
        expect(chats().queuedEditsBySession).toEqual({});
    });

    test("ends when its save went through and only the answer was lost", async () => {
        saveAnswer = () => new Promise(() => {});
        snapshotOf = () => snapshot([queued()]);
        await open("local");
        await act(async () => {
            chats().beginQueuedEdit("local:s1", queued());
            chats().updateQueuedEditText("local:s1", "changed");
        });
        await wait();
        await paste(png("edit.png"));
        await pressEnter();
        await relaunch();
        const saved = { ...queued(), revision: 2, text: "changed" };
        snapshotOf = () => snapshot([{ ...saved, attachments: [image("att-1")] }]);
        await open("local");
        expect(chats().queuedEditsBySession).toEqual({});
        expect(input().value).toBe("");
        expect(disk.names()).toEqual([]);
    });

    test("doesn't become the draft when it was saved and has gone out", async () => {
        saveAnswer = () => new Promise(() => {});
        snapshotOf = () => ({ ...snapshot([queued()]), items: [said("u-1", "changed")] });
        await open("local");
        await act(async () => {
            chats().beginQueuedEdit("local:s1", queued());
            chats().updateQueuedEditText("local:s1", "changed");
        });
        await wait();
        await paste(png("edit.png"));
        await pressEnter();
        await relaunch();
        snapshotOf = () => ({
            ...snapshot(),
            items: [said("u-1", "changed"), said("u-2", "changed", ["att-1"])],
        });
        await open("local");
        expect(chats().queuedEditsBySession).toEqual({});
        expect(input().value).toBe("");
        expect(thumbnails()).toBe(0);
        expect(disk.names()).toEqual([]);
    });

    test("keeps its new image when the save was refused", async () => {
        snapshotOf = () => snapshot([queued()]);
        await open("local");
        await act(async () => chats().beginQueuedEdit("local:s1", queued()));
        await wait();
        await paste(png("edit.png"));
        saveAnswer = () => new Error("The message was changed");
        await pressEnter();
        // Another device had changed only its attachments.
        queueChanged([{ ...queued(), revision: 2 }]);
        await wait();
        expect(chats().sessions["local:s1"]?.queuedPrompts[0]?.revision).toBe(2);
        expect(chats().queuedEditsBySession["local:s1"]?.promptId).toBe("p1");
        expect(thumbnails()).toBe(1);
        expect(disk.names()).toEqual(["edit.png"]);
        saveAnswer = () => ({ success: true });
        await pressEnter();
        expect(savedEdits().map(({ expectedRevision }) => expectedRevision)).toEqual([1, 2]);
        expect(chats().queuedEditsBySession).toEqual({});
        expect(disk.names()).toEqual([]);
    });

    test("leaves its new image to the draft when the message goes out meanwhile", async () => {
        snapshotOf = () => snapshot([queued()]);
        await open("local");
        await act(async () => chats().beginQueuedEdit("local:s1", queued()));
        await wait();
        await paste(png("edit.png"));
        queueChanged([]);
        await wait();
        expect(chats().queuedEditsBySession).toEqual({});
        expect(input().value).toBe("");
        expect(thumbnails()).toBe(1);
        expect(disk.names()).toEqual(["edit.png"]);
    });

    test("leaves nothing to the draft when its own save sends the message", async () => {
        const { promise, resolve } = Promise.withResolvers<unknown>();
        saveAnswer = () => promise;
        snapshotOf = () => snapshot([queued()]);
        await open("local");
        await act(async () => chats().beginQueuedEdit("local:s1", queued()));
        await wait();
        await paste(png("edit.png"));
        await pressEnter();
        // Also in a view opened meanwhile.
        await open("local");
        queueChanged([]);
        await wait();
        resolve({ success: true });
        await wait();
        expect(chats().queuedEditsBySession).toEqual({});
        expect(thumbnails()).toBe(0);
        expect(disk.names()).toEqual([]);
    });

    test("leaves an image that no longer fits to the draft when it is saved", async () => {
        const attached = (count: number) =>
            Array.from({ length: count }, (_, i) => image(`old-${i}`));
        const row = { ...queued(), attachments: attached(MEDIA_LIMITS.maxAttachments - 1) };
        snapshotOf = () => snapshot([row]);
        await open("local");
        await act(async () => chats().beginQueuedEdit("local:s1", row));
        await wait();
        await paste(png("edit.png"));
        // Another device took the last place.
        const full = { ...row, revision: 2, attachments: attached(MEDIA_LIMITS.maxAttachments) };
        snapshotOf = () => snapshot([full]);
        await open("local");
        await pressEnter();
        expect(savedEdits()).toHaveLength(1);
        expect(savedEdits()[0]?.attachments).toBeUndefined();
        expect(chats().queuedEditsBySession).toEqual({});
        expect(thumbnails()).toBe(1);
        expect(disk.names()).toEqual(["edit.png"]);
    });

    test("keeps an image removed after a save whose answer was lost", async () => {
        const row = { ...queued(), attachments: [image("old-1"), image("old-2")] };
        saveAnswer = () => new Promise(() => {});
        snapshotOf = () => snapshot([row]);
        await open("local");
        await act(async () => {
            chats().beginQueuedEdit("local:s1", row);
            chats().updateQueuedEditText("local:s1", "changed");
        });
        await wait();
        await pressEnter();
        await act(async () => chats().removeQueuedEditAttachment("local:s1", "old-1"));
        await wait();
        await relaunch();
        snapshotOf = () => snapshot([{ ...row, revision: 2, text: "changed" }]);
        await open("local");
        const edit = chats().queuedEditsBySession["local:s1"];
        expect(edit?.promptRevision).toBe(2);
        expect(edit?.existingAttachments.map(({ id }) => id)).toEqual(["old-2"]);
    });

    test("keeps the removal of an image whose save never arrived", async () => {
        const row = { ...queued(), attachments: [image("old-1"), image("old-2")] };
        saveAnswer = () => new Promise(() => {});
        snapshotOf = () => snapshot([row]);
        await open("local");
        await act(async () => {
            chats().beginQueuedEdit("local:s1", row);
            chats().removeQueuedEditAttachment("local:s1", "old-1");
        });
        await wait();
        await pressEnter();
        expect(savedEdits()).toMatchObject([{ keepAttachmentIds: ["old-2"] }]);
        await relaunch();
        snapshotOf = () => snapshot([{ ...row, revision: 2 }]);
        await open("local");
        const edit = chats().queuedEditsBySession["local:s1"];
        expect(edit?.promptRevision).toBe(2);
        expect(edit?.existingAttachments.map(({ id }) => id)).toEqual(["old-2"]);
    });

    test.each(["is still queued", "has gone out"])(
        "keeps a new image whose save never arrived when the message %s with its old text",
        async (now) => {
            saveAnswer = () => new Promise(() => {});
            snapshotOf = () => snapshot([queued()]);
            await open("local");
            await act(async () => chats().beginQueuedEdit("local:s1", queued()));
            await wait();
            await paste(png("edit.png"));
            await pressEnter();
            expect(savedEdits()).toMatchObject([{ attachments: ["att-1"] }]);
            await relaunch();
            // Another device had changed only its attachments.
            const row = { ...queued(), revision: 2, attachments: [image("x-1")] };
            snapshotOf = () =>
                now === "has gone out"
                    ? { ...snapshot(), items: [said("u-1", "queued", ["x-1"])] }
                    : snapshot([row]);
            await open("local");
            expect(thumbnails()).toBeGreaterThan(0);
            expect(disk.names()).toEqual(["edit.png"]);
        },
    );

    test.each(["is still queued", "has gone out"])(
        "leaves an image that didn't fit to the draft when only the answer was lost and it %s",
        async (now) => {
            const attached = (count: number) =>
                Array.from({ length: count }, (_, i) => image(`old-${i}`));
            const row = { ...queued(), attachments: attached(MEDIA_LIMITS.maxAttachments - 1) };
            const full = {
                ...row,
                revision: 2,
                attachments: attached(MEDIA_LIMITS.maxAttachments),
            };
            const before = [said("u-1", "earlier")];
            snapshotOf = () => ({ ...snapshot([row]), items: before });
            await open("local");
            await act(async () => {
                chats().beginQueuedEdit("local:s1", row);
                chats().updateQueuedEditText("local:s1", "changed");
            });
            await wait();
            await paste(png("edit.png"));
            snapshotOf = () => ({ ...snapshot([full]), items: before });
            await open("local");
            saveAnswer = () => new Promise(() => {});
            await pressEnter();
            expect(savedEdits()).toHaveLength(1);
            expect(savedEdits()[0]?.attachments).toBeUndefined();
            await relaunch();
            snapshotOf = () =>
                now === "has gone out"
                    ? {
                          ...snapshot(),
                          items: [
                              ...before,
                              said(
                                  "u-2",
                                  "changed",
                                  full.attachments.map(({ id }) => id),
                              ),
                          ],
                      }
                    : { ...snapshot([{ ...full, revision: 3, text: "changed" }]), items: before };
            await open("local");
            expect(chats().queuedEditsBySession).toEqual({});
            expect(input().value).toBe("");
            expect(thumbnails()).toBe(1);
            expect(disk.names()).toEqual(["edit.png"]);
        },
    );

    test("keeps an image that doesn't fit the draft for the next message", async () => {
        await editAndRelaunch("changed");
        composerImages("local:s1").add(
            "draft",
            Array.from({ length: MEDIA_LIMITS.maxAttachments }, (_, i) => png(`${i}.png`)),
        );
        snapshotOf = () => snapshot();
        await open("local");
        await wait();
        expect(thumbnails()).toBe(MEDIA_LIMITS.maxAttachments);
        expect(disk.names()).toContain("edit.png");
        // One picked now is refused for good.
        await paste(png("one-more.png"));
        expect(disk.names()).not.toContain("one-more.png");
        expect(disk.names()).toContain("edit.png");
        await pressEnter();
        await wait();
        expect(thumbnails()).toBe(1);
        expect(disk.names()).toEqual(["edit.png"]);
    });

    test("isn't judged by the transcript of a chat that isn't resumed yet", async () => {
        await editAndRelaunch("queued, changed");
        await act(async () => {
            await chats().loadTranscript("local", "s1", {
                sendRequest: (() =>
                    Promise.resolve({
                        snapshot: { ...snapshot(), generation: "transcript" },
                    })) as never,
                subscribeEvents: () => () => {},
            });
        });
        snapshotOf = () => snapshot([queued()]);
        await open("local");
        expect(input().value).toBe("queued, changed");
        expect(input().placeholder).toBe("Edit queued message…");
    });
});

test("a remote chat's draft is back after detaching, a relaunch and attaching again", async () => {
    await attach("remote");
    await open("remote");
    act(() => chats().setDraft("remote:s1", "for the other machine"));
    await paste(png("a.png"));
    await close();
    await act(async () => {
        await backends.getState().detach("remote");
    });
    await relaunch();
    await attach("remote");
    await open("remote");
    expect(input().value).toBe("for the other machine");
    expect(thumbnails()).toBe(1);

    // Also without a relaunch.
    await close();
    await act(async () => {
        await backends.getState().detach("remote");
    });
    await attach("remote");
    await open("remote");
    expect(input().value).toBe("for the other machine");
    expect(thumbnails()).toBe(1);
});

test("only a local chat says that a restart is near", async () => {
    await attach("remote");
    await open("local");
    expect(document.body.textContent).not.toContain(HINT);
    act(() => useRestartStore.setState({ view: waitingView }));
    expect(document.querySelector("[data-composer-notice]")?.textContent).toBe(HINT);
    await open("remote");
    expect(document.querySelector("textarea")).not.toBeNull();
    expect(document.body.textContent).not.toContain(HINT);
    await open("local");
    act(() => useRestartStore.setState({ view: { ...waitingView, phase: "idle" } }));
    expect(document.body.textContent).not.toContain(HINT);
});

describe("leaving a chat", () => {
    let stopSync: () => void = () => {};
    const requests = (type: string) =>
        (servers.get("local")?.received ?? []).filter((request) => request.type === type);
    const saves = () =>
        requests(MSG.CHAT_DRAFT_SAVE).map(({ payload }) => payload as ChatDraftSavePayload);

    beforeEach(async () => {
        draftRevision = 0;
        stopSync = startDraftSync();
        notifyBackendReady("local");
        await open("local");
    });

    afterEach(() => stopSync());

    test("switching to another tab saves the text at once and tells that the owner left", async () => {
        act(() => chats().setDraft("local:s1", "half an answer"));
        await wait();
        expect(saves()).toEqual([]);
        await close();
        await wait();
        expect(saves()).toMatchObject([{ sessionId: "s1", text: "half an answer", left: true }]);
    });

    test("a text that is saved already is only reported as left", async () => {
        act(() => chats().setDraft("local:s1", "half an answer"));
        await wait(900);
        expect(saves()).toHaveLength(1);
        expect(requests(MSG.CHAT_DRAFT_LEAVE)).toEqual([]);
        await close();
        await wait();
        expect(saves()).toHaveLength(1);
        expect(requests(MSG.CHAT_DRAFT_LEAVE).map(({ payload }) => payload)).toMatchObject([
            { sessionId: "s1", draftId: "d1" },
        ]);
    });

    test("a tab moved to the other side, a lost focus and a reconnect aren't leaving", async () => {
        act(() => chats().setDraft("local:s1", "half an answer"));
        const pane = (key: string) => (
            <SdkSessionPane
                key={key}
                tab={tab}
                sessionId="s1"
                workspaceKey="project:p-local"
                workingDir="/repo"
                onClose={() => {}}
            />
        );
        await act(async () => root?.render(pane("other side")));
        window.dispatchEvent(new Event("blur"));
        await wait();
        const { sessions } = chats();
        const loading = { ...sessions["local:s1"], connectionState: "loading" as const };
        act(() => useSdkSessionStore.setState({ sessions: { ...sessions, "local:s1": loading } }));
        await wait();
        expect(saves()).toEqual([]);

        servers.get("local")?.drop();
        for (let i = 0; i < 60 && saves().length === 0; i++) await wait(50);
        expect(saves()).toMatchObject([{ text: "half an answer" }]);
        expect(saves()[0].left).toBeUndefined();
        expect(requests(MSG.CHAT_DRAFT_LEAVE)).toEqual([]);
    });

    test("closing the window reports every shown chat at once", async () => {
        act(() => chats().setDraft("local:s1", "half an answer"));
        act(() => {
            window.dispatchEvent(new Event("pagehide"));
        });
        // Stored with the save that is on its way: there is no later moment.
        expect(localStorage.getItem("taskflow.draft-synced.local:s1")).toContain('"saveId":"save_');
        await wait();
        expect(saves()).toMatchObject([{ text: "half an answer", left: true }]);
    });
});

describe("the unsent text of an interrupted chat", () => {
    const interrupted: Tab = { ...tab, sessionState: "interrupted", resumeAvailable: true };
    const banner = () => document.querySelector('[data-testid="sdk-interrupted-banner"]');
    const block = () => banner()?.querySelector<HTMLElement>("[data-unsent-text]") ?? null;
    const findButton = (label: string) =>
        [...(banner()?.querySelectorAll("button") ?? [])].find(
            ({ textContent }) => textContent === label,
        );

    test("shows it above the buttons; Copy copies it and Clear empties the draft", async () => {
        chats().setDraft("local:s1", "first line\nsecond line");
        await open("local", interrupted);
        expect(block()?.textContent).toContain("Unsent answer");
        expect(block()?.textContent).toContain("first line\nsecond line");
        const resume = findButton("Resume Session");
        if (!resume) throw new Error("no Resume");
        const order = block()?.compareDocumentPosition(resume) ?? 0;
        expect(order & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

        const copy = spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
        try {
            await act(async () => findButton("Copy")?.click());
            expect(copy).toHaveBeenCalledWith("first line\nsecond line");
        } finally {
            copy.mockRestore();
        }

        await act(async () => findButton("Clear")?.click());
        expect(block()).toBeNull();
        expect(chats().draftsBySession["local:s1"] ?? "").toBe("");
        expect(findButton("Resume Session")).toBeDefined();
    });

    test("a blank text shows nothing, nor does a live chat", async () => {
        chats().setDraft("local:s1", " \n ");
        await open("local", interrupted);
        expect(banner()).not.toBeNull();
        expect(block()).toBeNull();

        chats().setDraft("local:s1", "in the input");
        await open("local");
        expect(document.querySelector("[data-unsent-text]")).toBeNull();
        expect(input().value).toBe("in the input");
    });
});
