import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rm } from "fs/promises";
import {
    MSG,
    SDK_TRANSCRIPT_GENERATION,
    type SdkSessionHistoryPageResponse,
    type SdkSessionItemDetailResponse,
    type SdkSessionTranscriptResponse,
    type SdkStreamEvent,
    type SessionCreateResponse,
    type SessionRef,
} from "@taskflow/shared";
import { config } from "../../config";
import type { ClientContext } from "../../ws/router";
import { expectRejects } from "../../../tests/expect-rejects";
import { createSdkSessionHarness } from "../../../tests/fake-sdk";

type Harness = Awaited<ReturnType<typeof createSdkSessionHarness>>;

const MOBILE: ClientContext = { clientId: "m1", principal: "mobile", mobileSessionId: "mob-1" };
const BIG_OUTPUT = "x".repeat(100_000);
/** Generous upper bound for the WS response envelope around a payload. */
const ENVELOPE_SLACK = 256;

function record(event: SdkStreamEvent, timestamp = "2026-12-16T10:00:00.000Z"): string {
    return JSON.stringify({ v: 1, timestamp, event });
}

function baseRecords(): string[] {
    return [
        record({ type: "turn.started", turnId: "t1", startedAt: "2026-12-16T10:00:00.000Z" }),
        record({
            type: "item.upsert",
            item: {
                id: "u1",
                turnId: "t1",
                createdAt: "2026-12-16T10:00:00.000Z",
                kind: "user_message",
                text: "Run the tests",
            },
        }),
        record({
            type: "item.upsert",
            item: {
                id: "a1",
                turnId: "t1",
                createdAt: "2026-12-16T10:00:01.000Z",
                kind: "assistant_message",
                text: "Running them now.",
                streaming: false,
            },
        }),
        record({
            type: "item.upsert",
            item: {
                id: "c1",
                turnId: "t1",
                createdAt: "2026-12-16T10:00:02.000Z",
                kind: "command_execution",
                command: "bun test",
                status: "running",
                output: BIG_OUTPUT,
            },
        }),
    ];
}

describe("read-only transcript of interrupted SDK sessions", () => {
    let h: Harness;
    let taskId: string;
    let projectId: string;

    beforeEach(async () => {
        h = await createSdkSessionHarness("taskflow-sdk-transcript-");
        const project = await h.store.addProject({ name: "proj", path: h.projectPath });
        projectId = project.id;
        const task = await h.store.createTask({
            projectId,
            title: "Task",
            description: "",
            worktree: { enabled: false, path: null, branch: null, pr: null },
        });
        taskId = task.id;
    });

    afterEach(async () => {
        await h.sdkManager.stopAllSessions();
        await rm(h.tempDir, { recursive: true, force: true });
    });

    function interruptedRef(id: string, overrides: Partial<SessionRef> = {}): SessionRef {
        return {
            id,
            type: "claude",
            mode: "sdk",
            label: "Claude",
            createdAt: "2026-12-16T10:00:00.000Z",
            instance: config.instanceId,
            state: "interrupted",
            nativeSessionId: `native-${id}`,
            cwd: h.projectPath,
            ...overrides,
        };
    }

    async function seedTaskSession(id: string, lines: string[], overrides?: Partial<SessionRef>) {
        await h.store.updateTask(taskId, (task) => ({
            sessions: [...task.sessions, interruptedRef(id, overrides)],
        }));
        await h.store.appendSdkSessionEvents(taskId, id, lines);
    }

    function transcript(sessionId: string, ctx?: ClientContext) {
        return h.router.handle(MSG.SDK_SESSION_TRANSCRIPT, { sessionId }, ctx) as Promise<
            SdkSessionTranscriptResponse
        >;
    }

    test("serves the persisted transcript as a read-only snapshot", async () => {
        await seedTaskSession("s1", baseRecords());
        const { snapshot } = await transcript("s1");

        expect(snapshot.sessionId).toBe("s1");
        expect(snapshot.generation).toBe(SDK_TRANSCRIPT_GENERATION);
        expect(snapshot.lastSequence).toBe(0);
        expect(snapshot.activeTurnId).toBeNull();
        expect(snapshot.pendingRequests).toEqual([]);
        expect(snapshot.hasMoreHistory).toBe(false);
        expect(snapshot.turns.map((t) => [t.turnId, t.status])).toEqual([["t1", "interrupted"]]);
        expect(snapshot.items.map((i) => i.id)).toEqual(["u1", "a1", "c1"]);
        const command = snapshot.items[2];
        expect(command.kind).toBe("command_execution");
        if (command.kind === "command_execution") {
            // Nothing runs while interrupted, so the card can open its full output.
            expect(command.status).toBe("failed");
            expect(command.outputTruncated).toBe(true);
        }
    });

    test("item detail returns the full retained output of a non-live session", async () => {
        await seedTaskSession("s1", baseRecords());
        let offset = 0;
        let full = "";
        while (true) {
            const chunk = (await h.router.handle(MSG.SDK_SESSION_ITEM_DETAIL, {
                sessionId: "s1",
                itemId: "c1",
                field: "output",
                offset,
            })) as SdkSessionItemDetailResponse;
            full += chunk.chunk;
            if (chunk.nextOffset === null) break;
            offset = chunk.nextOffset;
        }
        expect(full).toBe(BIG_OUTPUT);
    });

    test("pages older history within the frame budget, envelope included", async () => {
        const lines = [
            record({ type: "turn.started", turnId: "t1", startedAt: "2026-12-16T10:00:00.000Z" }),
        ];
        for (let i = 0; i < 40; i += 1) {
            lines.push(
                record({
                    type: "item.upsert",
                    item: {
                        id: `a${i}`,
                        turnId: "t1",
                        createdAt: "2026-12-16T10:00:01.000Z",
                        kind: "assistant_message",
                        text: `${i}:`.padEnd(60_000, "y"),
                        streaming: false,
                    },
                }),
            );
        }
        await seedTaskSession("big", lines);

        const { snapshot } = await transcript("big");
        const frameBytes = (payload: unknown) =>
            Buffer.byteLength(JSON.stringify({ type: MSG.SDK_SESSION_TRANSCRIPT, payload }));
        expect(frameBytes({ snapshot }) + ENVELOPE_SLACK).toBeLessThanOrEqual(1024 * 1024);
        expect(snapshot.hasMoreHistory).toBe(true);
        expect(snapshot.items.at(-1)?.id).toBe("a39");

        const page = (await h.router.handle(MSG.SDK_SESSION_HISTORY_PAGE, {
            sessionId: "big",
            cursor: snapshot.historyCursor,
            limitBytes: 10 * 1024 * 1024,
        })) as SdkSessionHistoryPageResponse;
        expect(frameBytes(page) + ENVELOPE_SLACK).toBeLessThanOrEqual(1024 * 1024);
        expect(page.items.length).toBeGreaterThan(0);
        expect(page.items.at(-1)?.id).toBe(`a${39 - snapshot.items.length}`);

        const garbageLimit = (await h.router.handle(MSG.SDK_SESSION_HISTORY_PAGE, {
            sessionId: "big",
            cursor: snapshot.historyCursor,
            limitBytes: "lots",
        })) as SdkSessionHistoryPageResponse;
        expect(frameBytes(garbageLimit)).toBeLessThanOrEqual(1024 * 1024);
    });

    test("reflects appends after a cached read", async () => {
        await seedTaskSession("s1", baseRecords());
        expect((await transcript("s1")).snapshot.items).toHaveLength(3);
        await h.store.appendSdkSessionEvents(taskId, "s1", [
            record({
                type: "item.upsert",
                item: {
                    id: "a2",
                    turnId: "t1",
                    createdAt: "2026-12-16T10:00:03.000Z",
                    kind: "assistant_message",
                    text: "Done.",
                    streaming: false,
                },
            }),
        ]);
        expect((await transcript("s1")).snapshot.items.map((i) => i.id)).toContain("a2");
    });

    test("rejects live, CLI, and unknown sessions", async () => {
        const created = (await h.router.handle(MSG.SESSION_CREATE, {
            taskId,
            type: "claude",
            mode: "sdk",
        })) as SessionCreateResponse;
        await expectRejects(transcript(created.sessionId), "live");

        await seedTaskSession("cli1", [], { mode: "cli" });
        await expectRejects(transcript("cli1"), "SDK session not found");
        await expectRejects(transcript("nope"), "SDK session not found");
    });

    test("mobile reads require an active pairing and an active task or project owner", async () => {
        await seedTaskSession("s1", baseRecords());
        expect((await transcript("s1", MOBILE)).snapshot.items).toHaveLength(3);

        await h.store.addMasterSession(interruptedRef("m1"));
        await h.store.appendSdkSessionEvents("master", "m1", baseRecords());
        expect((await transcript("m1")).snapshot.items).toHaveLength(3);
        await expectRejects(transcript("m1", MOBILE), "not accessible from mobile");
        await expectRejects(
            h.router.handle(
                MSG.SDK_SESSION_HISTORY_PAGE,
                { sessionId: "m1", cursor: "3" },
                MOBILE,
            ),
            "not accessible from mobile",
        );

        h.activeMobileSessions.delete("mob-1");
        await expectRejects(transcript("s1", MOBILE), "revoked");
    });

    test("a pairing revoked while the log is read never returns the transcript", async () => {
        await seedTaskSession("s1", baseRecords());
        const read = h.store.readSdkSessionEvents.bind(h.store);
        h.store.readSdkSessionEvents = async (ownerId, sessionId) => {
            h.activeMobileSessions.delete("mob-1");
            return read(ownerId, sessionId);
        };
        await expectRejects(transcript("s1", MOBILE), "revoked");
    });
});
