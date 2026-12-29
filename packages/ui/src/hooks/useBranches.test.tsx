import { afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MSG } from "@taskflow/shared";
import type { GitBranchesPayload, GitBranchesResult } from "@taskflow/shared";
import { closeConnection, openConnection, sendRequest } from "@/lib/connection-registry";
import { startTestServer, type TestServer } from "@/lib/test-ws-server";
import { resetBackend } from "@/stores/store-reset";
import { useBranches, type BranchesView } from "./useBranches";

const BACKEND = "use-branches";

/** A question the machine got, answered when the test says so. */
interface Question {
    payload: GitBranchesPayload;
    answer(value: GitBranchesResult | Error): void;
}

let server: TestServer;
let questions: Question[] = [];
let root: Root | null = null;
/** Every view that was rendered, oldest first. */
let views: BranchesView[] = [];

function list(name: string, originReached: boolean | null = null): GitBranchesResult {
    return {
        isGitRepo: true,
        base: "main",
        originReached,
        branches: [
            {
                name,
                local: "a".repeat(40),
                origin: null,
                committedAt: "2026-12-01T00:00:00.000Z",
                toPush: 0,
                toPull: 0,
                hold: null,
            },
        ],
        detachedWorktrees: [],
    };
}

const view = (): BranchesView => {
    const last = views.at(-1);
    if (!last) throw new Error("nothing rendered");
    return last;
};
const shown = () => view().result?.branches[0]?.name ?? null;

async function waitUntil(check: () => boolean): Promise<void> {
    const deadline = Date.now() + 3000;
    while (!check()) {
        if (Date.now() > deadline) throw new Error("Timed out");
        await act(async () => {
            await Bun.sleep(5);
        });
    }
}

/** Answers arrive in order, so after this one every answer sent so far was handled. */
async function settle(): Promise<void> {
    await act(async () => {
        await sendRequest(BACKEND, "marker", {});
    });
}

function Probe({ id, reloadKey }: { id: string | null; reloadKey?: string }) {
    views.push(useBranches(id ? { backendId: BACKEND, id } : null, reloadKey));
    return null;
}

async function render(id: string | null, reloadKey?: string): Promise<void> {
    await act(async () => root?.render(<Probe id={id} reloadKey={reloadKey} />));
}

async function question(index: number): Promise<Question> {
    await waitUntil(() => questions.length > index);
    return questions[index];
}

beforeAll(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

beforeEach(async () => {
    questions = [];
    views = [];
    server = startTestServer(BACKEND, (type, payload) =>
        type === MSG.GIT_BRANCHES
            ? new Promise((resolve) =>
                  questions.push({ payload: payload as GitBranchesPayload, answer: resolve }),
              )
            : {},
    );
    await openConnection(BACKEND, server.origin);
    root = createRoot(document.createElement("div"));
});

afterEach(() => {
    act(() => root?.unmount());
    closeConnection(BACKEND, "detach");
    resetBackend(BACKEND);
    server.stop();
});

test("shows what is known here, then what origin has", async () => {
    await render("p1");
    expect(view()).toMatchObject({ status: "loading", result: null, error: null });

    const known = await question(0);
    expect(known.payload).toEqual({ projectId: "p1", fetch: false });
    known.answer(list("known"));
    await waitUntil(() => shown() === "known");
    expect(view()).toMatchObject({ status: "ready", refreshing: true });

    const fetched = await question(1);
    expect(fetched.payload).toEqual({ projectId: "p1", fetch: true });
    fetched.answer(list("fetched", true));
    await waitUntil(() => shown() === "fetched");
    expect(view()).toMatchObject({ status: "ready", refreshing: false });
    expect(questions).toHaveLength(2);
});

test("a late first answer doesn't replace the second", async () => {
    await render("p1");
    const known = await question(0);
    act(() => view().refresh());
    const fetched = await question(1);

    fetched.answer(list("fetched", true));
    await waitUntil(() => shown() === "fetched");
    known.answer(list("known"));
    await settle();

    expect(shown()).toBe("fetched");
    // Origin was asked already.
    expect(questions).toHaveLength(2);
});

test("a project's late answer isn't shown for the next project", async () => {
    await render("a");
    const forA = await question(0);
    await render("b");
    expect(view()).toMatchObject({ status: "loading", result: null });
    const forB = await question(1);
    expect(forB.payload.projectId).toBe("b");

    forA.answer(list("of-a"));
    await settle();
    expect(shown()).toBeNull();

    forB.answer(list("of-b"));
    await waitUntil(() => shown() === "of-b");
    expect(views.every((v) => v.result?.branches[0]?.name !== "of-a")).toBe(true);
});

test("a changed project doesn't show the old list for a moment", async () => {
    await render("a");
    (await question(0)).answer(list("of-a"));
    await waitUntil(() => shown() === "of-a");
    views = [];
    await render("b");
    expect(views.map((v) => v.result)).toEqual(views.map(() => null));
});

test("a machine that doesn't know the request is unsupported, and isn't asked again", async () => {
    await render("p1");
    (await question(0)).answer(new Error("No handler for message type: git:branches"));
    await waitUntil(() => view().status === "unsupported");
    await settle();
    expect(questions).toHaveLength(1);
});

test("a failed first question is an error, and a refresh can still bring the list", async () => {
    await render("p1");
    (await question(0)).answer(new Error("git is missing"));
    await waitUntil(() => view().status === "error");
    expect(view().error).toBe("git is missing");

    act(() => view().refresh());
    (await question(1)).answer(list("fetched", true));
    await waitUntil(() => view().status === "ready");
    expect(view()).toMatchObject({ error: null, refreshing: false });
});

test("a failed fetch keeps the list", async () => {
    await render("p1");
    (await question(0)).answer(list("known"));
    (await question(1)).answer(new Error("git gave up"));
    await waitUntil(() => view().error !== null);
    expect(view()).toMatchObject({ status: "ready", error: "git gave up", refreshing: false });
    expect(shown()).toBe("known");
});

test("a new reload key and changed refs reload without fetching", async () => {
    await render("p1", "one");
    (await question(0)).answer(list("known"));
    (await question(1)).answer(list("fetched", false));
    await waitUntil(() => shown() === "fetched");

    await render("p1", "two");
    const byKey = await question(2);
    expect(byKey.payload.fetch).toBe(false);
    byKey.answer(list("by-key"));
    await waitUntil(() => shown() === "by-key");
    // The reload didn't ask origin, so what is known about it stays.
    expect(view().result?.originReached).toBe(false);

    server.broadcast(MSG.GIT_REPO_REFS_CHANGED, {});
    const byEvent = await question(3);
    expect(byEvent.payload.fetch).toBe(false);
    byEvent.answer(list("by-event"));
    await waitUntil(() => shown() === "by-event");
    await settle();
    expect(questions).toHaveLength(4);
});

test("a reload that overtakes a fetch is followed by another, for what the fetch brought", async () => {
    await render("p1");
    (await question(0)).answer(list("known"));
    const fetched = await question(1);
    server.broadcast(MSG.GIT_REPO_REFS_CHANGED, {});
    (await question(2)).answer(list("reloaded"));
    await waitUntil(() => shown() === "reloaded");

    fetched.answer(list("fetched", false));
    const again = await question(3);
    expect(again.payload.fetch).toBe(false);
    expect(shown()).toBe("reloaded");
    again.answer(list("again"));
    await waitUntil(() => shown() === "again");
    expect(view().result?.originReached).toBe(false);
    expect(view().refreshing).toBe(false);
});

test("a reload that began before a fetch was done doesn't undo it", async () => {
    await render("p1");
    (await question(0)).answer(list("known"));
    const fetched = await question(1);
    server.broadcast(MSG.GIT_REPO_REFS_CHANGED, {});
    const reload = await question(2);
    fetched.answer(list("fetched", true));
    await waitUntil(() => shown() === "fetched");

    // Read before the fetch changed the refs.
    reload.answer(list("known"));
    const again = await question(3);
    expect(again.payload.fetch).toBe(false);
    expect(shown()).toBe("fetched");
    again.answer(list("again"));
    await waitUntil(() => shown() === "again");
    await settle();
    expect(questions).toHaveLength(4);
});

test("an older fetch doesn't overwrite what a newer one says about origin", async () => {
    await render("p1");
    (await question(0)).answer(list("known"));
    const older = await question(1);
    act(() => view().refresh());
    const newer = await question(2);
    newer.answer(list("newer", true));
    await waitUntil(() => shown() === "newer");

    older.answer(list("older", false));
    (await question(3)).answer(list("again"));
    await waitUntil(() => shown() === "again");
    expect(view().result?.originReached).toBe(true);
});

test("without a project nothing is asked", async () => {
    await render(null);
    await settle();
    expect(questions).toHaveLength(0);
    expect(view()).toMatchObject({ status: "loading", result: null, refreshing: false });
});
