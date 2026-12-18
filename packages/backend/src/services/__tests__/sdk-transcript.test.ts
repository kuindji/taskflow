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

    test("media fields survive compaction checkpoints and come back in a history page", async () => {
        const attachments = [
            { id: "att-1", name: "shot.png", mimeType: "image/png", sizeBytes: 10, width: 2 },
        ];
        const outputImages = [{ index: 0, mimeType: "image/png", sizeBytes: 20 }];
        const generatedImages = [{ path: "/tmp/generated.png" }];
        const lines = [
            record({ type: "turn.started", turnId: "t1", startedAt: "2026-12-16T10:00:00.000Z" }),
            record({
                type: "item.upsert",
                item: {
                    id: "u1",
                    turnId: "t1",
                    createdAt: "2026-12-16T10:00:00.000Z",
                    kind: "user_message",
                    text: "Look",
                    attachments,
                },
            }),
            record({
                type: "item.upsert",
                item: {
                    id: "a1",
                    turnId: "t1",
                    createdAt: "2026-12-16T10:00:01.000Z",
                    kind: "assistant_message",
                    text: "Made one",
                    streaming: true,
                    generatedImages,
                },
            }),
            record({
                type: "item.upsert",
                item: {
                    id: "tool-1",
                    turnId: "t1",
                    createdAt: "2026-12-16T10:00:02.000Z",
                    kind: "tool_call",
                    toolName: "screenshot",
                    status: "running",
                    output: "",
                    outputImages,
                },
            }),
        ];
        await seedTaskSession("media", lines);

        // More than 32 MiB of deltas trims the upserts above, so compaction must
        // rebuild each item from a metadata checkpoint.
        const chunk = "x".repeat(1024 * 1024);
        const targets = [
            { itemId: "u1", field: "text" },
            { itemId: "a1", field: "text" },
            { itemId: "tool-1", field: "output" },
        ] as const;
        const deltas: string[] = [];
        for (let i = 0; i < 34; i += 1) {
            const target = targets[i % targets.length];
            deltas.push(
                record({ type: "item.delta", turnId: "t1", ...target, delta: `${i}:${chunk}` }),
            );
        }
        // Later items push the media items out of the first snapshot into history.
        for (let i = 0; i < 40; i += 1) {
            deltas.push(
                record({
                    type: "item.upsert",
                    item: {
                        id: `f${i}`,
                        turnId: "t1",
                        createdAt: "2026-12-16T10:00:03.000Z",
                        kind: "assistant_message",
                        text: `${i}:`.padEnd(60_000, "y"),
                        streaming: false,
                    },
                }),
            );
        }
        await h.store.appendSdkSessionEvents(taskId, "media", deltas);

        const retained = await h.store.readSdkSessionEvents(taskId, "media");
        expect(retained.some((line) => line.includes('"Look"'))).toBe(false);

        // The transcript is rebuilt from disk, as after a restart.
        const { snapshot } = await transcript("media");
        expect(snapshot.hasMoreHistory).toBe(true);
        const seen = [...snapshot.items];
        let cursor = snapshot.historyCursor ?? null;
        while (cursor) {
            const page = (await h.router.handle(MSG.SDK_SESSION_HISTORY_PAGE, {
                sessionId: "media",
                cursor,
                limitBytes: 512 * 1024,
            })) as SdkSessionHistoryPageResponse;
            seen.push(...page.items);
            cursor = page.nextCursor;
        }
        const byId = new Map(seen.map((item) => [item.id, item]));
        const user = byId.get("u1");
        const assistant = byId.get("a1");
        const tool = byId.get("tool-1");
        expect(user?.kind === "user_message" && user.attachments).toEqual(attachments);
        expect(assistant?.kind === "assistant_message" && assistant.generatedImages).toEqual(
            generatedImages,
        );
        expect(tool?.kind === "tool_call" && tool.outputImages).toEqual(outputImages);
    });
});
