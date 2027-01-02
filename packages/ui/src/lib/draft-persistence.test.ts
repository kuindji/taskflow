import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { MSG, type SdkQueuedPrompt } from "@taskflow/shared";
import {
    queuedEditImageScope,
    useSdkSessionStore,
    type DraftSyncRecord,
} from "@taskflow/session-ui";
import { useProjectStore } from "@/stores/project-store";
import { resetBackend } from "@/stores/store-reset";
import { useTaskStore } from "@/stores/task-store";
import { notifyBackendReady } from "./backend-ready";
import { closeConnection, openConnection } from "./connection-registry";
import { composerImages, forgetDraftImages } from "./draft-images";
import { startDraftPersistence } from "./draft-persistence";
import { flushDrafts, settleDrafts } from "./draft-writes";
import { createFakeImageDb } from "./fake-image-db";
import { startTestServer, type TestServer } from "./test-ws-server";
import { unsavedReport } from "./unsaved-work";

const KEY = "local:s1";

let disk = createFakeImageDb();
let stop: () => void = () => {};
let server: TestServer | null = null;

const chats = () => useSdkSessionStore.getState();
const labels = () => unsavedReport().items.map(({ label }) => label);
/** The stored text; null without an entry. */
function storedText(key = KEY): string | null {
    const json = localStorage.getItem(`taskflow.draft-synced.${key}`);
    return json === null ? null : (JSON.parse(json) as { text: string }).text;
}
const isSubmittedStored = (key = KEY) => localStorage.getItem(`taskflow.submitted.${key}`) !== null;
/** What the backend confirmed of a text. */
const confirmed = (text: string, revision: number): DraftSyncRecord => ({
    draftId: "d1",
    revision,
    confirmedText: text,
    pending: null,
    editedAt: null,
});

const shown = (scope = "draft", key = KEY) =>
    composerImages(key)
        .list(scope)
        .map(({ file }) => file.name);
const png = (name: string) => new File([new Uint8Array(4)], name, { type: "image/png" });

/** Runs `check` after every change of the storage; `full`: nothing can be written. */
function watchStorage({ check = () => {}, full = false }): () => void {
    const storage = localStorage;
    const watched = {
        getItem: (name: string) => storage.getItem(name),
        setItem(name: string, value: string) {
            if (full) throw new DOMException("full", "QuotaExceededError");
            storage.setItem(name, value);
            check();
        },
        removeItem(name: string) {
            storage.removeItem(name);
            check();
        },
    };
    Object.defineProperty(globalThis, "localStorage", { value: watched, configurable: true });
    return () =>
        Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
}

function prompt(overrides: Partial<SdkQueuedPrompt> = {}): SdkQueuedPrompt {
    return { id: "p1", revision: 3, text: "queued", createdAt: "", ...overrides };
}

async function settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 5));
}

function removeAll(key = KEY): void {
    composerImages(key).remove(
        composerImages(key)
            .list("draft")
            .map(({ id }) => id),
    );
}

/** What a new page finds: nothing in memory, only what is stored. */
async function relaunch(): Promise<void> {
    stop();
    useSdkSessionStore.setState({
        sessions: {},
        draftsBySession: {},
        draftRevisionsBySession: {},
        queuedEditsBySession: {},
        submittedBySession: {},
        draftSyncBySession: {},
    });
    stop = startDraftPersistence({ imageDb: disk.db });
    await settle();
}

beforeEach(async () => {
    localStorage.clear();
    disk = createFakeImageDb();
    await relaunch();
});

afterEach(() => {
    stop();
    stop = () => {};
    closeConnection("local", "detach");
    resetBackend("local");
    server?.stop();
    server = null;
    useTaskStore.setState({ tasks: [] });
    useProjectStore.setState({ projects: [] });
    localStorage.clear();
});

test("text and a queued edit come back after a relaunch", async () => {
    chats().setDraft(KEY, "half a thought");
    chats().beginQueuedEdit("local:s2", prompt());
    chats().updateQueuedEditText("local:s2", "queued, changed");
    await flushDrafts();
    await relaunch();

    expect(chats().draftsBySession).toEqual({ [KEY]: "half a thought" });
    expect(chats().queuedEditsBySession["local:s2"]).toMatchObject({
        promptId: "p1",
        promptRevision: 3,
        text: "queued, changed",
        originalText: "queued",
        restored: true,
    });
});

test("text is stored a moment after the typing, and at once when the page goes away", async () => {
    chats().setDraft(KEY, "typed");
    expect(localStorage.length).toBe(0);
    window.dispatchEvent(new Event("pagehide"));
    expect(storedText()).toBe("typed");

    chats().setDraft(KEY, "typed more");
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(storedText()).toBe("typed more");
});

test("a sent or emptied draft doesn't come back, nor does an edit that ended", async () => {
    chats().setDraft(KEY, "sent");
    chats().setDraft("local:s2", "emptied");
    chats().beginQueuedEdit("local:s3", prompt());
    await flushDrafts();
    chats().clearDraftIfRevision(KEY, chats().draftRevisionsBySession[KEY] ?? 0);
    chats().setDraft("local:s2", "");
    chats().cancelQueuedEdit("local:s3");
    // Without waiting: the app may be gone in the next moment.
    expect(localStorage.length).toBe(0);
    await relaunch();
    expect(chats().draftsBySession).toEqual({});
    expect(chats().queuedEditsBySession).toEqual({});
});

test("images come back in order, a removed one doesn't", async () => {
    composerImages(KEY).add("draft", [png("a.png"), png("b.png")]);
    composerImages(KEY).add("draft", [png("c.png")]);
    composerImages("local:s2").add("draft", [png("other.png")]);
    await flushDrafts();
    const second = composerImages(KEY).list("draft")[1];
    composerImages(KEY).remove([second?.id ?? ""]);
    await settle();
    await relaunch();
    expect(shown()).toEqual(["a.png", "c.png"]);
    expect(shown("draft", "local:s2")).toEqual(["other.png"]);
});

test("an image removed while it is being stored is deleted afterwards", async () => {
    const resume = disk.pause();
    composerImages(KEY).add("draft", [png("a.png")]);
    removeAll();
    expect(await settleDrafts(5)).toEqual({ allSaved: true });
    resume();
    await settle();
    expect(disk.names()).toEqual([]);
});

test("the images of an edit go with it, unless they moved to the draft", async () => {
    const scope = queuedEditImageScope("p1");
    chats().beginQueuedEdit(KEY, prompt());
    composerImages(KEY).add(scope, [png("a.png")]);
    chats().cancelQueuedEdit(KEY);
    expect(shown(scope)).toEqual([]);

    chats().beginQueuedEdit(KEY, prompt());
    composerImages(KEY).add(scope, [png("b.png")]);
    composerImages(KEY).move(scope, "draft");
    chats().cancelQueuedEdit(KEY);
    await flushDrafts();
    await relaunch();
    expect(shown(scope)).toEqual([]);
    expect(shown()).toEqual(["b.png"]);
});

test("a full storage doesn't stop the typing and counts as unsaved work", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    const storage = localStorage;
    const full = {
        setItem() {
            throw new DOMException("full", "QuotaExceededError");
        },
    };
    Object.defineProperty(globalThis, "localStorage", { value: full, configurable: true });
    disk.fail(new DOMException("full", "QuotaExceededError"));
    try {
        chats().setDraft(KEY, "long text");
        composerImages("local:s2").add("draft", [png("a.png")]);
        await flushDrafts();
        expect(chats().draftsBySession[KEY]).toBe("long text");
        expect(shown("draft", "local:s2")).toEqual(["a.png"]);
        expect(labels()).toEqual(["Unsent message in a chat", "Unsent message in a chat"]);

        const before = unsavedReport().revision;
        await flushDrafts();
        expect(unsavedReport().revision).toBe(before);
        chats().setDraft(KEY, "longer text");
        await flushDrafts();
        expect(unsavedReport().revision).toBeGreaterThan(before);
    } finally {
        Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
        log.mockRestore();
    }
    chats().setDraft(KEY, "short");
    await flushDrafts();
    expect(labels()).toHaveLength(1);
    disk.fail(null);
    removeAll("local:s2");
    expect(labels()).toEqual([]);
});

test("a write that failed is tried again, and is no new loss when it fails again", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    disk.fail(new Error("full"));
    composerImages(KEY).add("draft", [png("a.png")]);
    expect(await settleDrafts()).toEqual({ allSaved: false });
    const { revision } = unsavedReport();
    expect(await settleDrafts()).toEqual({ allSaved: false });
    expect(unsavedReport().revision).toBe(revision);
    log.mockRestore();
    disk.fail(null);
    expect(await settleDrafts()).toEqual({ allSaved: true });
    expect(disk.names()).toEqual(["a.png"]);
    expect(labels()).toEqual([]);
});

test("a write that stays stuck doesn't undo the agreement to lose it", async () => {
    const resume = disk.pause();
    composerImages(KEY).add("draft", [png("a.png")]);
    expect(await settleDrafts(5)).toEqual({ allSaved: false });
    const { revision } = unsavedReport();
    expect(await settleDrafts(5)).toEqual({ allSaved: false });
    expect(unsavedReport().revision).toBe(revision);
    resume();
    await flushDrafts();
    expect(labels()).toEqual([]);
});

test("detaching a machine keeps what is stored, also what was typed just before", async () => {
    chats().setDraft("remote:s1", "for later");
    composerImages("remote:s1").add("draft", [png("a.png")]);
    resetBackend("remote");
    await flushDrafts();
    await relaunch();
    expect(chats().draftsBySession).toEqual({ "remote:s1": "for later" });
    expect(shown("draft", "remote:s1")).toEqual(["a.png"]);
});

test("a removed image doesn't come back when the app ends before it is deleted", async () => {
    composerImages(KEY).add("draft", [png("a.png")]);
    await flushDrafts();
    disk.pause();
    removeAll();
    expect(disk.names()).toEqual(["a.png"]);
    const next = createFakeImageDb();
    for (const image of await disk.db.all()) await next.db.put(image);
    disk = next;
    await relaunch();
    expect(shown()).toEqual([]);
    expect(disk.names()).toEqual([]);
    expect(localStorage.length).toBe(0);
});

test("what happens to an image before it is loaded counts", async () => {
    const scope = queuedEditImageScope("p1");
    chats().beginQueuedEdit(KEY, prompt());
    composerImages(KEY).add(scope, [png("moved.png")]);
    composerImages("local:s2").add("draft", [png("forgotten.png")]);
    await flushDrafts();
    const resume = disk.pauseReading();
    await relaunch();
    expect(composerImages(KEY).isLoaded()).toBe(false);
    composerImages(KEY).move(scope, "draft");
    chats().moveQueuedEditToDraft(KEY);
    forgetDraftImages("local:s2");
    resume();
    await settle();
    expect(composerImages(KEY).isLoaded()).toBe(true);
    expect(shown()).toEqual(["moved.png"]);
    expect(shown("draft", "local:s2")).toEqual([]);
    await relaunch();
    expect(shown()).toEqual(["moved.png"]);
});

test("detaching keeps the newer text that couldn't be stored, and that it isn't", async () => {
    chats().setDraft("remote:s1", "older");
    await flushDrafts();
    const log = spyOn(console, "error").mockImplementation(() => {});
    const storage = localStorage;
    const full = {
        setItem() {
            throw new DOMException("full", "QuotaExceededError");
        },
    };
    Object.defineProperty(globalThis, "localStorage", { value: full, configurable: true });
    try {
        chats().setDraft("remote:s1", "newer");
        await flushDrafts();
    } finally {
        Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
        log.mockRestore();
    }
    resetBackend("remote");
    expect(chats().draftsBySession["remote:s1"]).toBe("newer");
    expect(labels()).toHaveLength(1);
    chats().setDraft("remote:s1", "");
    expect(labels()).toEqual([]);
});

test("the message being sent is noted at once, until the backend has taken it", async () => {
    const id = chats().beginSubmit(KEY, {
        text: "go",
        imageIds: ["image-1"],
        attachmentIds: ["att-1"],
    });
    await relaunch();
    expect(chats().submittedBySession[KEY]).toEqual({
        clientMessageId: id,
        text: "go",
        imageIds: ["image-1"],
        attachmentIds: ["att-1"],
        afterItemId: null,
        answer: "unknown",
    });
    chats().endSubmit(KEY, id, "taken");
    expect(localStorage.length).toBe(0);
});

test("a chat closed for good takes its draft along", async () => {
    server = startTestServer("local", () => ({}));
    await openConnection("local", server.origin);
    chats().setDraft(KEY, "text");
    composerImages(KEY).add("draft", [png("a.png")]);
    await flushDrafts();
    server.broadcast(MSG.SESSION_EXITED, { sessionId: "s1", exitCode: 0 });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(localStorage.length).toBe(0);
    expect(disk.names()).toEqual([]);
});

test("drafts of chats that are gone are dropped once the machine's chats are known", async () => {
    let answer = true;
    server = startTestServer("local", (type) => {
        if (type !== MSG.MASTER_SESSIONS_LIST) return {};
        if (!answer) return new Error("busy");
        return { sessions: [{ id: "in-master", type: "claude", label: "M", createdAt: "" }] };
    });
    await openConnection("local", server.origin);
    for (const id of ["in-master", "in-task", "in-project", "gone"]) {
        chats().setDraft(`local:${id}`, id);
    }
    chats().setDraft("remote:gone", "not loaded yet");
    composerImages("local:only-image").add("draft", [png("a.png")]);
    await flushDrafts();
    await relaunch();
    const sessions = (id: string) => [{ id, type: "claude" as const, label: id, createdAt: "" }];
    useTaskStore.setState({
        tasks: [
            {
                id: "t1",
                projectId: "p1",
                title: "t1",
                sessions: sessions("in-task"),
                backendId: "local",
            } as unknown as ReturnType<typeof useTaskStore.getState>["tasks"][number],
        ],
    });
    useProjectStore.setState({
        projects: [
            {
                id: "p1",
                name: "p1",
                path: "/p1",
                sessions: sessions("in-project"),
                attributes: [],
                createdAt: "",
                backendId: "local",
            },
        ],
    });
    // Begun after the start: its chat may not be in the lists yet.
    chats().setDraft("local:new", "new");

    answer = false;
    notifyBackendReady("local");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(Object.keys(chats().draftsBySession)).toContain("local:gone");

    answer = true;
    notifyBackendReady("local");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(Object.keys(chats().draftsBySession).sort()).toEqual([
        "local:in-master",
        "local:in-project",
        "local:in-task",
        "local:new",
        "remote:gone",
    ]);
    expect(disk.names()).toEqual([]);
});

test("text and what the backend confirmed of it come back together", async () => {
    chats().setDraft(KEY, "abc and more");
    chats().setDraftSync(KEY, confirmed("abc", 5));
    await flushDrafts();
    await relaunch();
    expect(chats().draftsBySession).toEqual({ [KEY]: "abc and more" });
    expect(chats().draftSyncBySession).toEqual({ [KEY]: confirmed("abc", 5) });
    // A change of the record alone is stored too.
    chats().setDraftSync(KEY, confirmed("abc and more", 6));
    await flushDrafts();
    await relaunch();
    expect(chats().draftSyncBySession).toEqual({ [KEY]: confirmed("abc and more", 6) });
});

test("a cleared text stays stored until the backend has confirmed it", async () => {
    chats().setDraft(KEY, "abc");
    chats().setDraftSync(KEY, confirmed("abc", 5));
    await flushDrafts();
    chats().setDraft(KEY, "");
    // Without waiting: the app may be gone in the next moment.
    expect(storedText()).toBe("");
    await relaunch();
    expect(chats().draftsBySession[KEY] ?? "").toBe("");
    expect(chats().draftSyncBySession).toEqual({ [KEY]: confirmed("abc", 5) });
    chats().setDraftSync(KEY, confirmed("", 6));
    expect(localStorage.length).toBe(0);
});

test("a save is noted before it goes out", () => {
    chats().setDraft(KEY, "abc");
    const pending = { saveId: "save-1", text: "abc", base: null };
    chats().setDraftSync(KEY, { ...confirmed("", 0), draftId: null, pending });
    expect(localStorage.getItem(`taskflow.draft-synced.${KEY}`)).toContain("save-1");
});

test("the stored text never has a sent message without its note", async () => {
    chats().setDraft(KEY, "go");
    await flushDrafts();
    // Not stored yet when Send is pressed.
    chats().setDraft(KEY, "go there");
    const seen: Array<[string | null, boolean]> = [];
    const unwatch = watchStorage({
        check: () => seen.push([storedText(), isSubmittedStored()]),
    });
    try {
        const id = chats().beginSubmit(KEY, { text: "go there", imageIds: [], attachmentIds: [] });
        expect(storedText()).toBe("go there");
        chats().setDraft(KEY, "go there and back");
        // As `SdkSessionView` does it.
        chats().setDraft(KEY, "and back");
        chats().endSubmit(KEY, id, "taken");
        expect(seen.at(-1)).toEqual(["and back", false]);
        // What came before Send is no sent text yet.
        const sending = seen.slice(seen.findIndex(([, isSubmitted]) => isSubmitted));
        expect(sending.length).toBeGreaterThan(1);
        for (const [text, isSubmitted] of sending) {
            if (text?.startsWith("go")) expect(isSubmitted).toBe(true);
        }
    } finally {
        unwatch();
    }
});

test("the note of a sent message stays while the text without it can't be stored", async () => {
    chats().setDraft(KEY, "go");
    const id = chats().beginSubmit(KEY, { text: "go", imageIds: [], attachmentIds: [] });
    const log = spyOn(console, "error").mockImplementation(() => {});
    const unwatch = watchStorage({ full: true });
    try {
        chats().setDraft(KEY, "next message");
        chats().endSubmit(KEY, id, "taken");
        expect([storedText(), isSubmittedStored()]).toEqual(["go", true]);
    } finally {
        unwatch();
        log.mockRestore();
    }
    await settle();
    // There is room again.
    await flushDrafts();
    expect([storedText(), isSubmittedStored()]).toEqual(["next message", false]);
});

test("a text cleared while nothing can be stored doesn't come back", async () => {
    chats().setDraft(KEY, "abc");
    chats().setDraftSync(KEY, confirmed("abc", 5));
    await flushDrafts();
    const unwatch = watchStorage({ full: true });
    try {
        chats().setDraft(KEY, "");
        expect(storedText()).toBeNull();
        expect(labels()).toEqual([]);
    } finally {
        unwatch();
    }
});

test("a draft from before the sync is moved to its new place", async () => {
    stop();
    localStorage.setItem(`taskflow.draft.${KEY}`, "from before");
    await relaunch();
    expect(chats().draftsBySession).toEqual({ [KEY]: "from before" });
    // Without a record it is known as one from before.
    expect(chats().draftSyncBySession).toEqual({});
    await flushDrafts();
    expect(Object.keys(localStorage)).toEqual([`taskflow.draft-synced.${KEY}`]);
    await relaunch();
    expect(chats().draftsBySession).toEqual({ [KEY]: "from before" });
    expect(chats().draftSyncBySession).toEqual({});
});

test("a stored draft that isn't readable is ignored", async () => {
    stop();
    localStorage.setItem(`taskflow.draft-synced.${KEY}`, "{");
    localStorage.setItem("taskflow.draft-synced.local:s2", JSON.stringify({ text: 3 }));
    localStorage.setItem(
        "taskflow.draft-synced.local:s3",
        JSON.stringify({ text: "kept", sync: { revision: "x" } }),
    );
    await relaunch();
    expect(chats().draftsBySession).toEqual({ "local:s3": "kept" });
    expect(chats().draftSyncBySession).toEqual({});
});

test("files added while a message went out are in the draft once, however often it is restored", async () => {
    chats().setDraft(KEY, "go");
    chats().beginSubmit(KEY, { text: "go", imageIds: [], attachmentIds: [] });
    chats().addPathsToDraft(KEY, "/a.txt");
    await relaunch();
    expect(chats().draftsBySession[KEY]).toBe("go /a.txt ");
    chats().setDraftSync(KEY, confirmed("", 1));
    await flushDrafts();
    await relaunch();
    expect(chats().draftsBySession[KEY]).toBe("go /a.txt ");
    resetBackend("local");
    await flushDrafts();
    await relaunch();
    expect(chats().draftsBySession[KEY]).toBe("go /a.txt ");
});

test("detaching a machine keeps the record, also of a clearing that isn't confirmed", async () => {
    chats().setDraft("remote:s1", "abc and more");
    chats().setDraftSync("remote:s1", confirmed("abc", 5));
    chats().setDraft("remote:s2", "gone");
    chats().setDraftSync("remote:s2", confirmed("gone", 2));
    chats().setDraft("remote:s2", "");
    resetBackend("remote");
    const records = { "remote:s1": confirmed("abc", 5), "remote:s2": confirmed("gone", 2) };
    expect(chats().draftSyncBySession).toEqual(records);
    await flushDrafts();
    await relaunch();
    expect(chats().draftsBySession).toEqual({ "remote:s1": "abc and more" });
    expect(chats().draftSyncBySession).toEqual(records);
});

test("detaching a machine leaves a message that another one is sending as it is", () => {
    const id = chats().beginSubmit(KEY, { text: "", imageIds: ["i1"], attachmentIds: ["a1"] });
    chats().addPathsToDraft(KEY, "/a.txt");
    chats().setDraft("remote:s1", "for later");
    resetBackend("remote");
    expect(chats().submittedBySession[KEY]?.answer).toBe("open");
    chats().endSubmit(KEY, id, "taken");
    expect(chats().draftsBySession[KEY]).toBe("/a.txt ");
});

test("forgetting all draft images prunes the cached composer, while scoped forgetting keeps it", () => {
    const first = composerImages(KEY);
    expect(composerImages(KEY)).toBe(first);
    forgetDraftImages(KEY, "draft");
    expect(composerImages(KEY)).toBe(first);
    forgetDraftImages(KEY);
    expect(composerImages(KEY)).not.toBe(first);
});
