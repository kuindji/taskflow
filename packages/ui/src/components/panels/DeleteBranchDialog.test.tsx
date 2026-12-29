import { afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MSG } from "@taskflow/shared";
import type { GitBranchDeletePayload, GitBranchDeletePreview } from "@taskflow/shared";
import { closeConnection, openConnection, sendRequest } from "@/lib/connection-registry";
import { startTestServer, type TestServer } from "@/lib/test-ws-server";
import { resetBackend } from "@/stores/store-reset";
import { DeleteBranchDialog } from "./DeleteBranchDialog";

const BACKEND = "delete-branch";
const LOCAL = "a".repeat(40);
const ORIGIN = "b".repeat(40);
const LOST = { local: 1, origin: 0, both: 3 };
const WORKTREE = { path: "/repo/.worktrees/topic", changedFiles: 0 };

function preview(over: Partial<GitBranchDeletePreview> = {}): GitBranchDeletePreview {
    return {
        local: LOCAL,
        origin: ORIGIN,
        originReached: true,
        merged: false,
        worktree: null,
        lost: LOST,
        ...over,
    };
}

let answerPreview: () => unknown;
let answerDelete: () => unknown;
let server: TestServer;
let root: Root;
let closed: number;

beforeAll(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

beforeEach(async () => {
    closed = 0;
    answerPreview = () => preview();
    answerDelete = () => ({ success: true });
    server = startTestServer(BACKEND, (type) => {
        if (type === MSG.GIT_BRANCH_DELETE_PREVIEW) return answerPreview();
        if (type === MSG.GIT_BRANCH_DELETE) return answerDelete();
        return {};
    });
    await openConnection(BACKEND, server.origin);
    root = createRoot(document.createElement("div"));
});

afterEach(async () => {
    await settle();
    act(() => root.unmount());
    document.body.replaceChildren();
    closeConnection(BACKEND, "detach");
    resetBackend(BACKEND);
    server.stop();
});

async function settle(): Promise<void> {
    await act(async () => {
        await sendRequest(BACKEND, "marker", {});
    });
}

async function open(over?: Partial<GitBranchDeletePreview>): Promise<void> {
    if (over) answerPreview = () => preview(over);
    await act(async () =>
        root.render(
            <DeleteBranchDialog
                project={{ backendId: BACKEND, id: "p1" }}
                branch="topic"
                onClose={() => closed++}
            />,
        ),
    );
    await settle();
}

const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
const text = () => dialog()?.textContent ?? "";
const boxes = () => [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
const labelOf = (box: HTMLInputElement) => box.closest("label")?.textContent ?? "";
/** Every checkbox's label, and whether it is ticked. */
const ticks = () => Object.fromEntries(boxes().map((box) => [labelOf(box), box.checked]));

async function tick(label: string): Promise<void> {
    const box = boxes().find((candidate) => labelOf(candidate) === label);
    if (!box) throw new Error(`no checkbox ${label}: ${text()}`);
    await act(async () => box.click());
}

function button(label: string): HTMLButtonElement {
    const found = [...(dialog()?.querySelectorAll("button") ?? [])].find(
        (candidate) => candidate.textContent === label,
    );
    if (!found) throw new Error(`no button ${label}: ${text()}`);
    return found;
}

async function press(label: string): Promise<void> {
    await act(async () => button(label).click());
    await settle();
}

const requests = (type: string) =>
    server.received.filter((request) => request.type === type).map(({ payload }) => payload);
const deletions = () => requests(MSG.GIT_BRANCH_DELETE) as GitBranchDeletePayload[];

test("opens at once and checks first", async () => {
    let answer = (_: GitBranchDeletePreview) => {};
    answerPreview = () => new Promise((resolve) => (answer = resolve));
    await open();
    expect(text()).toContain("topic");
    expect(text()).toContain("Checking");
    expect(button("Delete").disabled).toBe(true);
    expect(requests(MSG.GIT_BRANCH_DELETE_PREVIEW)).toEqual([{ projectId: "p1", branch: "topic" }]);
    answer(preview());
    await settle();
    expect(text()).not.toContain("Checking");
    expect(button("Delete").disabled).toBe(false);
});

test("a failed check shows why, and can be repeated", async () => {
    answerPreview = () => new Error('Branch "topic" is used by the task "Fix login"');
    await open();
    expect(text()).toContain('Branch "topic" is used by the task "Fix login"');
    answerPreview = () => preview();
    await press("Retry");
    expect(text()).not.toContain("is used by");
    expect(ticks()).toEqual({ "Local branch": true, "On origin": false });
});

test("a merged branch has everything ticked", async () => {
    await open({ merged: true, lost: { local: 0, origin: 0, both: 0 }, worktree: WORKTREE });
    expect(ticks()).toEqual({ Worktree: true, "Local branch": true, "On origin": true });
    expect(text()).not.toContain("lost");
});

test("one that isn't merged keeps its copy on origin, unless told otherwise", async () => {
    await open({ worktree: WORKTREE });
    expect(ticks()).toEqual({ Worktree: true, "Local branch": true, "On origin": false });
});

test("the local branch can't go without its worktree", async () => {
    await open({ worktree: WORKTREE });
    await tick("Worktree");
    expect(ticks()).toMatchObject({ Worktree: false, "Local branch": false });
    expect(button("Delete").disabled).toBe(true);
    await tick("Local branch");
    expect(ticks()).toMatchObject({ Worktree: true, "Local branch": true });
    await tick("Local branch");
    expect(ticks()).toMatchObject({ Worktree: true, "Local branch": false });
});

test("says what the current choice would lose", async () => {
    await open({ worktree: WORKTREE });
    // Only the local copy.
    expect(text()).toContain("1 commit will be lost.");
    // Both.
    await tick("On origin");
    expect(text()).toContain("3 commits will be lost.");
    // Only origin's.
    await tick("Worktree");
    expect(text()).not.toContain("lost");
    // Only the worktree.
    await tick("On origin");
    await tick("Worktree");
    expect(ticks()).toEqual({ Worktree: true, "Local branch": false, "On origin": false });
    expect(text()).not.toContain("lost");
});

test("warns about the worktree's changed files while it is ticked", async () => {
    await open({ worktree: { ...WORKTREE, changedFiles: 2 } });
    expect(text()).toContain("2 uncommitted files will be lost.");
    await tick("Worktree");
    expect(text()).not.toContain("uncommitted");
});

test("with one thing there is only the question", async () => {
    await open({ origin: null, lost: { local: 1, origin: 0, both: 1 } });
    expect(boxes()).toHaveLength(0);
    expect(text()).toContain("1 commit will be lost.");
    await press("Delete");
    expect(deletions()[0].remove).toEqual({ worktree: false, local: true, origin: false });
});

test("a branch that is only on origin is deleted there, merged or not", async () => {
    await open({ local: null, lost: { local: 0, origin: 4, both: 4 } });
    expect(boxes()).toHaveLength(0);
    expect(text()).toContain("4 commits will be lost.");
    await press("Delete");
    expect(deletions()).toEqual([
        {
            projectId: "p1",
            branch: "topic",
            remove: { worktree: false, local: false, origin: true },
            seen: { local: null, origin: ORIGIN, originReached: true, changedFiles: 0, lost: 4 },
        },
    ]);
    expect(closed).toBe(1);
});

test("with origin out of reach its copy can't be deleted, and may still have the commits", async () => {
    await open({ originReached: false, merged: true, lost: { local: 2, origin: 0, both: 2 } });
    expect(ticks()).toMatchObject({ "Local branch": true });
    const origin = boxes().find((box) => labelOf(box).startsWith("On origin"));
    expect(origin).toMatchObject({ checked: false, disabled: true });
    expect(text()).toContain("Could not reach origin");
    expect(text()).toContain("2 commits will be lost.");
    expect(text()).toContain("Could not check origin, so commits may still be there.");
    await press("Delete");
    expect(deletions()[0]).toMatchObject({
        remove: { worktree: false, local: true, origin: false },
        seen: { originReached: false, lost: 2 },
    });
});

test("only on an origin that can't be reached there is nothing to delete", async () => {
    await open({ local: null, originReached: false });
    expect(text()).toContain("Could not reach origin");
    expect(button("Delete").disabled).toBe(true);
});

test("sends the choice with exactly what was shown for it", async () => {
    await open({ worktree: { ...WORKTREE, changedFiles: 2 } });
    await tick("On origin");
    await press("Delete");
    expect(deletions()).toEqual([
        {
            projectId: "p1",
            branch: "topic",
            remove: { worktree: true, local: true, origin: true },
            seen: { local: LOCAL, origin: ORIGIN, originReached: true, changedFiles: 2, lost: 3 },
        },
    ]);
    expect(closed).toBe(1);
});

test("only the worktree: no commits are at stake", async () => {
    await open({ worktree: WORKTREE });
    await tick("Local branch");
    await press("Delete");
    expect(deletions()[0]).toMatchObject({
        remove: { worktree: true, local: false, origin: false },
        seen: { lost: 0 },
    });
});

test("a refusal stays in the dialog and leads to a new check, which keeps the owner's ticks", async () => {
    answerDelete = () => new Error('Branch "topic" has changed. Nothing was deleted.');
    await open({ worktree: WORKTREE });
    await tick("On origin");
    await press("Delete");
    expect(closed).toBe(0);
    expect(text()).toContain('Branch "topic" has changed. Nothing was deleted.');

    const moved = "c".repeat(40);
    answerPreview = () => preview({ local: moved, lost: { local: 2, origin: 0, both: 5 } });
    answerDelete = () => ({ success: true });
    await press("Check again");
    expect(text()).not.toContain("has changed");
    expect(ticks()).toEqual({ "Local branch": true, "On origin": true });
    expect(text()).toContain("5 commits will be lost.");
    await press("Delete");
    expect(deletions()[1]).toMatchObject({ seen: { local: moved, lost: 5 } });
    expect(closed).toBe(1);
});

test("a second click while deleting sends nothing, and the dialog stays until it is done", async () => {
    let answer = (_: unknown) => {};
    answerDelete = () => new Promise((resolve) => (answer = resolve));
    await open();
    const target = button("Delete");
    await act(async () => {
        target.click();
        target.click();
    });
    await settle();
    expect(deletions()).toHaveLength(1);
    expect(button("Cancel").disabled).toBe(true);
    await act(async () => {
        document.activeElement?.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        );
    });
    expect(closed).toBe(0);
    answer({ success: true });
    await settle();
    expect(closed).toBe(1);
});

test("Cancel closes without deleting", async () => {
    await open();
    await press("Cancel");
    expect(closed).toBe(1);
    expect(deletions()).toHaveLength(0);
});
