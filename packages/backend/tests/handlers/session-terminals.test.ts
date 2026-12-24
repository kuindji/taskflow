import { afterEach, describe, expect, it } from "bun:test";
import { rm } from "fs/promises";
import { MSG } from "@taskflow/shared";
import type {
    SessionHistoryResponse,
    SessionRef,
    TerminalAttachPayload,
    TerminalGrid,
    TerminalGridEvent,
} from "@taskflow/shared";
import { config } from "../../src/config";
import { registerClosedChatHandlers } from "../../src/handlers/closed-chat";
import type { ClientContext } from "../../src/ws/router";
import { expectRejects } from "../expect-rejects";
import { createSdkSessionHarness } from "../fake-sdk";
import { createFakeTerminals } from "../fake-terminals";
import { themeColors } from "../theme-colors";

const desktop: ClientContext = { clientId: "desktop", principal: "local" };
const laptop: ClientContext = { clientId: "laptop", principal: "local" };
const phone: ClientContext = { clientId: "phone", principal: "mobile", mobileSessionId: "mob-1" };
const big = { cols: 180, rows: 50 };
const narrow = { cols: 54, rows: 60 };
const both = { cols: 54, rows: 50 };

let booted: Awaited<ReturnType<typeof createSdkSessionHarness>>[] = [];

afterEach(async () => {
    for (const { lifecycle } of booted) await lifecycle.drainSessionOutput();
    for (const { tempDir } of booted) await rm(tempDir, { recursive: true, force: true });
    booted = [];
});

/** The session handlers over the real PTY manager and terminal viewers, with fake processes. */
async function boot(reuse?: string) {
    const { ptyManager, processes, failSpawn } = createFakeTerminals();
    const harness = await createSdkSessionHarness("session-terminals-", {
        ptyManager,
        tempDir: reuse,
        history: true,
    });
    booted.push(harness);
    const { router, store, broadcasts, closedChats, lifecycle } = harness;
    registerClosedChatHandlers({
        router,
        closedChats,
        sessionLifecycle: lifecycle,
        terminalViewers: harness.terminalViewers,
    });
    const project =
        (await store.listProjects())[0] ??
        (await store.addProject({ name: "p", path: harness.projectPath }));
    const send = (type: string, payload: unknown, ctx: ClientContext) =>
        router.handle(type, payload, ctx);
    return {
        ...harness,
        project,
        processes,
        ptyManager,
        send,
        failSpawn,
        attach: (
            sessionId: string,
            payload: Omit<TerminalAttachPayload, "sessionId">,
            ctx = desktop,
        ) => send(MSG.TERMINAL_ATTACH, { sessionId, ...payload }, ctx),
        async create(payload: object = {}, ctx = desktop) {
            const created = (await send(
                MSG.SESSION_CREATE,
                { projectId: project.id, type: "claude", mode: "cli", ...payload },
                ctx,
            )) as { sessionId: string };
            return created.sessionId;
        },
        /** What the clients were told about the terminal, in order. */
        told: () =>
            broadcasts
                .filter(({ type }) => type === MSG.TERMINAL_OUTPUT || type === MSG.TERMINAL_GRID)
                .map(({ type, payload }) => {
                    if (type === MSG.TERMINAL_OUTPUT) return (payload as { data: string }).data;
                    const { sessionId: _, ...grid } = payload as TerminalGridEvent;
                    return grid;
                }),
        ref: (id: string, ref: Partial<SessionRef> = {}): SessionRef => ({
            id,
            type: "claude",
            mode: "cli",
            label: "Claude",
            createdAt: "2026-12-01T10:00:00.000Z",
            instance: config.instanceId,
            nativeSessionId: `native-${id}`,
            cwd: harness.projectPath,
            agentOptions: { type: "claude" },
            ...ref,
        }),
    };
}

describe("shared size", () => {
    it("two clients leave the terminal at the smaller size, and each change keeps its place", async () => {
        const t = await boot();
        const id = await t.create({ cols: 80, rows: 24 });
        const [process] = t.processes;
        expect(await t.attach(id, big)).toEqual({ grid: big });
        process.print("one");
        expect(await t.attach(id, narrow, laptop)).toEqual({ grid: both });
        process.print("two");
        await t.send(MSG.TERMINAL_DETACH, { sessionId: id }, laptop);
        expect(process.sizes).toEqual([{ cols: 80, rows: 24 }, big, both, big]);
        expect(t.told()).toEqual([
            { cols: 80, rows: 24, sequence: 0, revision: 1 },
            { ...big, sequence: 0, revision: 2 },
            "one",
            { ...both, sequence: 1, revision: 3 },
            "two",
            { ...big, sequence: 2, revision: 4 },
        ]);
    });
    it("a client that disconnects gives the size back", async () => {
        const t = await boot();
        const id = await t.create();
        await t.attach(id, big);
        await t.attach(id, narrow, laptop);
        t.terminalViewers.disconnect("laptop");
        expect(t.processes[0].sizes.at(-1)).toEqual(big);
    });
    it("a client without a size doesn't count", async () => {
        const t = await boot();
        const id = await t.create();
        await t.attach(id, big);
        expect(await t.attach(id, {}, laptop)).toEqual({ grid: big });
        expect(t.processes[0].sizes).toHaveLength(2);
    });
    it("half a size and an impossible one are refused", async () => {
        const t = await boot();
        const id = await t.create();
        t.broadcasts.length = 0;
        await expectRejects(t.attach(id, { cols: 80 }), "Invalid terminal size");
        await expectRejects(t.attach(id, { cols: 0, rows: 24 }), "Invalid terminal size");
        expect(t.told()).toEqual([]);
    });
    it("an SDK session has no terminal", async () => {
        const t = await boot();
        const id = await t.create({ mode: "sdk" });
        const refusal = "PTY operations are not supported on SDK sessions";
        await expectRejects(t.attach(id, big), refusal);
        await t.lifecycle.prepareForShutdown();
        const after = await boot(t.tempDir);
        await expectRejects(after.attach(id, big), refusal);
        expect(after.terminalViewers.isAttached("desktop", id)).toBe(false);
    });
    it("an older client still sets the size, but not while another shows the terminal", async () => {
        const t = await boot();
        const id = await t.create();
        const [process] = t.processes;
        await t.send(MSG.TERMINAL_RESIZE, { sessionId: id, ...big }, desktop);
        expect(process.sizes.at(-1)).toEqual(big);
        await t.attach(id, narrow, laptop);
        await t.send(MSG.TERMINAL_RESIZE, { sessionId: id, ...big }, desktop);
        expect(process.sizes.at(-1)).toEqual(narrow);
        await t.send(MSG.TERMINAL_DETACH, { sessionId: id }, laptop);
        expect(process.sizes.at(-1)).toEqual(big);
    });
    it("a snapshot can leave out most of the scrollback", async () => {
        const t = await boot();
        const id = await t.create({ cols: 80, rows: 24 });
        t.processes[0].print(
            Array.from({ length: 100 }, (_, i) => `line${String(i)}.`).join("\r\n"),
        );
        await Bun.sleep(5);
        const lines = async (scrollback?: number) => {
            const response = await t.send(
                MSG.SESSION_SNAPSHOT,
                { sessionId: id, scrollback },
                desktop,
            );
            return (response as { snapshot: string }).snapshot.match(/line\d+\./g)?.length;
        };
        expect(await lines(10)).toBe(34);
        expect(await lines()).toBe(100);
    });
});

describe("answers", () => {
    const cursor = "\x1b[1;1R";

    it("a phone's input is never taken for an answer, nor is a key marked as typed", async () => {
        const t = await boot();
        const id = await t.create();
        const [{ written }] = t.processes;
        const input = (payload: object, ctx: ClientContext) =>
            t.send(MSG.SESSION_INPUT, { sessionId: id, data: cursor, ...payload }, ctx);
        await t.attach(id, { ...narrow, colors: themeColors("#101010") }, phone);
        await input({}, desktop);
        expect(written).toEqual([]);
        await input({ typed: true }, desktop);
        await input({}, phone);
        expect(written).toEqual([cursor, cursor]);
    });
    it("the colours come with attach, or with the start", async () => {
        const background = "\x1b]11;rgb:1010/1010/1010\x1b\\";
        const colors = themeColors("#101010");
        const t = await boot();
        const id = await t.create();
        await t.attach(id, { ...narrow, colors }, phone);
        t.processes[0].print("\x1b]11;?\x07");
        await Bun.sleep(5);
        expect(t.processes[0].written).toEqual([background]);

        const second = await t.create({ terminalColors: colors });
        await t.attach(second, narrow, { ...phone, clientId: "other-phone" });
        await t.attach(second, big);
        t.processes[1].print("\x1b]11;?\x07");
        await Bun.sleep(5);
        expect(t.processes[1].written).toEqual([background]);
    });
    it("colours of another shape are refused", async () => {
        const t = await boot();
        const id = await t.create();
        const colors = { background: "#000000" } as never;
        await expectRejects(t.attach(id, { colors }), "Invalid terminal colors");
    });
});

describe("a process that starts", () => {
    it("has the size of the clients that wait for it", async () => {
        const t = await boot();
        await t.store.updateProject(t.project.id, {
            sessions: [t.ref("s1", { state: "interrupted", bootId: "earlier" })],
        });
        expect(await t.attach("s1", big)).toEqual({ grid: null });
        await t.send(MSG.SESSION_RESUME, { sessionId: "s1", cols: 100, rows: 30 }, laptop);
        expect(t.processes[0].sizes).toEqual([big]);
    });
    it("has it after a restart, too, when nobody asked for the resume", async () => {
        const before = await boot();
        const id = await before.create();
        await before.lifecycle.prepareForShutdown();
        const t = await boot(before.tempDir);
        await t.attach(id, big);
        await t.lifecycle.resumeSession(id);
        expect(t.processes[0].sizes).toEqual([big]);
    });
    it("has it when a closed chat is restored", async () => {
        const t = await boot();
        const owner = { projectId: t.project.id };
        const closedAt = new Date().toISOString();
        await t.closedChats.put({ version: 1, owner, closedAt, ref: t.ref("s1") });
        await t.attach("s1", big);
        await t.send(MSG.CLOSED_CHAT_RESTORE, { sessionId: "s1", cols: 100, rows: 30 }, laptop);
        expect(t.processes[0].sizes).toEqual([big]);
    });
    it("has the requested size when nobody waits", async () => {
        const t = await boot();
        await t.create({ cols: 100, rows: 30 });
        expect(t.processes[0].sizes).toEqual([{ cols: 100, rows: 30 }]);
    });
    it("has nothing to do with a phone that stayed on the exit screen", async () => {
        const t = await boot();
        // Without a message there is nothing to restore.
        const id = await t.create({ prompt: "hello" });
        await t.attach(id, big);
        await t.attach(id, narrow, phone);
        await t.send(MSG.SESSION_CLOSE, { sessionId: id }, desktop);
        const exited = t.broadcasts.findIndex(({ type }) => type === MSG.SESSION_EXITED);
        expect(exited).toBeGreaterThan(-1);
        t.broadcasts.length = 0;

        await t.send(MSG.CLOSED_CHAT_RESTORE, { sessionId: id }, desktop);
        expect(t.processes[1].sizes).toEqual([big]);
        expect(t.terminalViewers.isAttached("phone", id)).toBe(false);
        // The desktop still draws the size it shared with the phone.
        expect(t.told()).toEqual([{ ...big, sequence: 0, revision: 4 }]);
    });
    it("leaves no phone attached when it can't start", async () => {
        const t = await boot();
        await t.store.updateProject(t.project.id, {
            sessions: [t.ref("s1", { state: "interrupted", bootId: "earlier" })],
        });
        t.terminalViewers.attach({ clientId: "phone", mobile: true }, "s1", narrow);
        t.failSpawn();
        await expectRejects(
            t.send(MSG.SESSION_RESUME, { sessionId: "s1" }, desktop),
            "no such command",
        );
        expect(t.terminalViewers.isAttached("phone", "s1")).toBe(false);
    });
});

describe("saved output", () => {
    const long = "word ".repeat(20).trim();
    const fromPhone = { ...phone, clientId: "p" };

    async function interrupted(...entries: [data: string, grid?: TerminalGrid][]) {
        const t = await boot();
        await t.store.updateProject(t.project.id, {
            sessions: [t.ref("s1", { state: "interrupted", bootId: "earlier" })],
        });
        for (const [i, [data, grid]] of entries.entries()) {
            await t.store.appendSessionOutput(t.project.id, "s1", i + 1, data, { grid });
        }
        const history = (fit?: TerminalGrid, ctx = desktop) =>
            t.send(
                MSG.SESSION_HISTORY,
                { sessionId: "s1", projectId: t.project.id, fit },
                ctx,
            ) as Promise<SessionHistoryResponse>;
        const entriesNow = async () => {
            await t.lifecycle.drainSessionOutput();
            return t.store.getSessionHistoryEntries(t.project.id, "s1");
        };
        return { ...t, history, entriesNow };
    }

    it("comes back at the size asked for, or as it is", async () => {
        const t = await interrupted(["first\r\n", big], [`\x1b[5;40r${long}`, big]);
        expect(await t.history()).toEqual({
            data: `first\r\n\x1b[5;40r${long}`,
            lastSequence: 2,
        });
        for (const ctx of [desktop, fromPhone]) {
            const { data, lastSequence } = await t.history(narrow, ctx);
            expect(data).not.toContain("\x1b[5;40r");
            expect(data).toContain(long);
            expect(lastSequence).toBe(2);
        }
        await expectRejects(t.history({ cols: 0, rows: 5 }), "Invalid terminal size");
    });
    it("is saved with the size it was printed at", async () => {
        const t = await boot();
        const id = await t.create({ cols: 80, rows: 24 });
        t.processes[0].print("one");
        await t.attach(id, big);
        t.processes[0].print("two");
        await Bun.sleep(5);
        await t.lifecycle.drainSessionOutput();
        expect(await t.store.getSessionHistoryEntries(t.project.id, id)).toEqual([
            { data: "one", sequence: 1, grid: { cols: 80, rows: 24 } },
            { data: "two", sequence: 2, grid: big },
        ]);
    });
    it("starts the next process, and the log says where that began", async () => {
        const t = await interrupted([`\x1b[?1049h\x1b[H${long}`, big]);
        await t.send(MSG.SESSION_RESUME, { sessionId: "s1", ...narrow }, fromPhone);
        t.processes[0].print("new output");
        await Bun.sleep(5);
        const { snapshot } = await t.ptyManager.getSnapshot("s1");
        expect(snapshot).toBe(`${long}\r\nnew output`);
        expect((await t.entriesNow()).slice(1)).toEqual([
            { data: "", sequence: 1, restart: true, grid: narrow },
            { data: "new output", sequence: 2, grid: narrow },
        ]);
    });
    it("a phone unpaired while it is rendered starts nothing", async () => {
        const t = await interrupted([long, big]);
        const read = t.store.getSessionHistoryEntries.bind(t.store);
        t.store.getSessionHistoryEntries = async (...args) => {
            const entries = await read(...args);
            // The rendering takes longer than this.
            setTimeout(() => t.activeMobileSessions.delete("mob-1"));
            return entries;
        };
        await expectRejects(
            t.send(MSG.SESSION_RESUME, { sessionId: "s1", ...narrow }, fromPhone),
            "revoked",
        );
        expect(t.processes).toEqual([]);
        expect(await read(t.project.id, "s1")).toHaveLength(1);
    });
    it("a size that changes while it is rendered is applied afterwards", async () => {
        const t = await interrupted([long, big]);
        await t.attach("s1", big);
        const read = t.store.getSessionHistoryEntries.bind(t.store);
        t.store.getSessionHistoryEntries = async (...args) => {
            const entries = await read(...args);
            await t.attach("s1", narrow, laptop);
            return entries;
        };
        await t.send(MSG.SESSION_RESUME, { sessionId: "s1" }, desktop);
        expect(t.processes[0].sizes).toEqual([big, both]);
        expect((await t.entriesNow())[1]).toMatchObject({ restart: true, grid: big });
    });
});
