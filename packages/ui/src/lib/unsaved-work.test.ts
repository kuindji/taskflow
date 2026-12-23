import { afterEach, beforeEach, expect, test } from "bun:test";
import type { UnsavedReport } from "@taskflow/shared";
import {
    clearEditorDirty,
    isEditorDirty,
    setEditorDirty,
} from "@/components/panes/editor-dirty-state";
import { useMarkdownInputStore } from "@/stores/markdown-input-store";
import { useRestartStore, isCovered, startRestartSync } from "@/stores/restart-store";
import { useSessionStore } from "@/stores/session-store";
import { resetBackend } from "@/stores/store-reset";
import { forgetDraftPart, saveDraftPart, settleDrafts } from "./draft-writes";
import { startUnsavedInputs } from "./unsaved-inputs";
import { sendUnsavedWork, setUnsavedWork, unsavedReport } from "./unsaved-work";
import { startWindowFreeze } from "./window-freeze";

const previousBridge = window.taskflow;
let sent: UnsavedReport[] = [];
let freeze: () => Promise<UnsavedReport> = () => Promise.reject(new Error("unset"));
let release: () => void = () => {};
const stops: (() => void)[] = [];

const labels = () => unsavedReport().items.map((item) => item.label);
const last = () => sent.at(-1);

beforeEach(() => {
    const bridge: Partial<NonNullable<Window["taskflow"]>> = {
        setUnsavedWork: (report) => sent.push(report),
        onFreezeWindow: (handler) => {
            freeze = handler;
            return () => {};
        },
        onReleaseWindow: (handler) => {
            release = handler;
            return () => {};
        },
        onRestartView: () => () => {},
        onOpenRestartDialog: () => () => {},
        getRestartView: () => new Promise(() => {}),
    };
    window.taskflow = bridge as NonNullable<Window["taskflow"]>;
    sent = [];
});

afterEach(() => {
    release();
    stops.splice(0).forEach((stop) => stop());
    for (const { id } of unsavedReport().items) setUnsavedWork(id, null);
    useSessionStore.setState({ tabsByWorkspace: {}, activeTabByWorkspace: {} });
    useMarkdownInputStore.setState({ editors: {} });
    window.taskflow = previousBridge;
});

test("an edited file is unsaved until it is saved, discarded or closed", () => {
    setEditorDirty("local", "/repo/notes.md", true);
    expect(last()?.items.map((item) => item.label)).toEqual(["notes.md"]);
    setEditorDirty("local", "/repo/notes.md", false);
    expect(last()?.items).toEqual([]);

    setEditorDirty("local", "/repo/notes.md", true);
    clearEditorDirty("local", "/repo/notes.md");
    expect(last()?.items).toEqual([]);
});

test("the same path on two machines is two files, also on Windows", () => {
    setEditorDirty("local", "/repo/a.ts", true);
    setEditorDirty("remote", "/repo/a.ts", true);
    setEditorDirty("remote", "C:\\repo\\b.ts", true);
    expect(labels()).toEqual(["a.ts", "a.ts", "b.ts"]);
    resetBackend("remote");
    expect(labels()).toEqual(["a.ts"]);
    expect(last()?.items).toHaveLength(1);
    expect(isEditorDirty("remote", "/repo/a.ts")).toBe(false);
});

test("the revision grows with every edit, also of the same file", () => {
    setEditorDirty("local", "/repo/a.ts", true);
    const first = last()?.revision ?? 0;
    setEditorDirty("local", "/repo/a.ts", true);
    expect(last()?.revision).toBeGreaterThan(first);
    expect(last()?.items).toHaveLength(1);
});

test("a file that has no edits sends nothing", () => {
    setEditorDirty("local", "/repo/a.ts", false);
    clearEditorDirty("local", "/repo/a.ts");
    expect(sent).toEqual([]);
});

test("the full set is sent on load", () => {
    setEditorDirty("local", "/repo/a.ts", true);
    sent = [];
    sendUnsavedWork();
    expect(last()?.items.map((item) => item.label)).toEqual(["a.ts"]);
});

test("a Markdown input box with text is unsaved while its session has a tab", () => {
    stops.push(startUnsavedInputs());
    const tab = { id: "s1", type: "claude" as const, label: "Fix login", sessionId: "s1" };
    useSessionStore.setState({ tabsByWorkspace: { master: [tab] } });
    const { setBuffer, clearBuffer } = useMarkdownInputStore.getState();
    setBuffer("s1", "  ");
    expect(labels()).toEqual([]);
    setBuffer("s1", "hello");
    expect(labels()).toEqual(["Input for Fix login"]);
    const before = unsavedReport().revision;
    setBuffer("s1", "hello!");
    expect(unsavedReport().revision).toBeGreaterThan(before);

    // Something else in the tabs doesn't count as an edit.
    const after = unsavedReport().revision;
    useSessionStore.setState({ tabsByWorkspace: { master: [tab], other: [] } });
    expect(unsavedReport().revision).toBe(after);

    clearBuffer("s1");
    expect(labels()).toEqual([]);
    setBuffer("s1", "again");
    useSessionStore.setState({ tabsByWorkspace: {} });
    expect(labels()).toEqual([]);
});

test("a freeze covers the window and answers after a paused draft write", async () => {
    stops.push(startRestartSync(), startWindowFreeze());
    let finish: () => void = () => {};
    void saveDraftPart(
        "local:s1",
        "image",
        () => new Promise<void>((resolve) => (finish = resolve)),
    );
    let answer: UnsavedReport | null = null;
    const frozen = freeze().then((report) => (answer = report));
    expect(isCovered(useRestartStore.getState())).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(answer).toBeNull();
    finish();
    await frozen;
    expect(answer as UnsavedReport | null).toEqual(unsavedReport());
    expect(labels()).toEqual([]);
    release();
    expect(isCovered(useRestartStore.getState())).toBe(false);
});

test("a freeze names the draft whose write takes too long, until it is written", async () => {
    stops.push(startWindowFreeze({ draftLimitMs: 20 }));
    useSessionStore.setState({
        tabsByWorkspace: {
            master: [{ id: "s1", type: "claude", label: "Fix login", sessionId: "s1" }],
        },
    });
    let finish: () => void = () => {};
    const saved = saveDraftPart(
        "local:s1",
        "image",
        () => new Promise<void>((resolve) => (finish = resolve)),
    );
    const report = await freeze();
    expect(report.items.map((item) => item.label)).toEqual(["Unsent message in Fix login"]);
    finish();
    await saved;
    expect(labels()).toEqual([]);
});

test("a draft write that fails is unsaved until the image is removed", async () => {
    await saveDraftPart("local:s1", "image", () => Promise.reject(new Error("quota")));
    expect(labels()).toEqual(["Unsent message in a chat"]);
    forgetDraftPart("local:s1", "image");
    expect(labels()).toEqual([]);
});

test("a detached machine's drafts hold nothing", async () => {
    await saveDraftPart("remote:s1", "image", () => Promise.reject(new Error("quota")));
    let fail: (error: Error) => void = () => {};
    const write = saveDraftPart(
        "remote:s2",
        "image",
        () => new Promise<void>((_resolve, reject) => (fail = reject)),
    );
    resetBackend("remote");
    expect(labels()).toEqual([]);
    expect(await settleDrafts(10)).toEqual({ allSaved: false });
    fail(new Error("quota"));
    await write;
    expect(labels()).toEqual([]);
});

test("text typed before the cover is in the freeze's answer", async () => {
    stops.push(startWindowFreeze());
    queueMicrotask(() => setUnsavedWork("new-task", "New task"));
    expect((await freeze()).items.map((item) => item.label)).toEqual(["New task"]);
});
