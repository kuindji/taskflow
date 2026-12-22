import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { AgentType } from "@taskflow/shared";
import { Database } from "bun:sqlite";
import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import {
    firstMessageFromTranscript,
    readFirstNativeMessage,
} from "../../src/services/first-message";
import { buildAgentLaunchSpec } from "../../src/services/internal-agent-skill";

const ID = "4f1c2d3e-0000-4000-8000-000000000001";
const TEXT = "Why does the login test\nfail on Mondays?";

const lines = (records: unknown[]) => records.map((record) => JSON.stringify(record)).join("\n");

/** How one agent stores a chat: what surrounds the user's messages, and how one looks. */
interface AgentFixture {
    type: AgentType;
    id?: string;
    /** Every record that is not a message somebody typed. */
    noise: unknown[];
    message: (text: string) => unknown;
    write: (home: string, records: unknown[]) => Promise<void>;
}

const writeLines = (path: string) => async (home: string, records: unknown[]) => {
    await mkdir(dirname(join(home, path)), { recursive: true });
    await writeFile(join(home, path), `${lines(records)}\n`);
};

async function writeOpenCode(
    home: string,
    schema: string[],
    insert: (db: Database) => void,
): Promise<void> {
    await mkdir(home, { recursive: true });
    const db = new Database(join(home, "opencode.db"));
    try {
        for (const statement of schema) db.run(statement);
        insert(db);
    } finally {
        db.close();
    }
}

const FIXTURES: Record<string, AgentFixture> = {
    Claude: {
        type: "claude",
        noise: [
            { type: "summary", summary: "Not this" },
            {
                type: "user",
                isMeta: true,
                isSidechain: false,
                message: {
                    role: "user",
                    content: "<local-command-caveat>x</local-command-caveat>",
                },
            },
            {
                type: "user",
                isSidechain: true,
                message: { role: "user", content: "A helper's task" },
            },
            {
                type: "user",
                isSidechain: false,
                message: {
                    role: "user",
                    content: "<command-name>/clear</command-name>\n  <command-args></command-args>",
                },
            },
            {
                type: "user",
                isSidechain: false,
                message: { role: "user", content: [{ type: "tool_result", content: "output" }] },
            },
        ],
        message: (text) => ({
            type: "user",
            isSidechain: false,
            message: { role: "user", content: [{ type: "text", text }] },
        }),
        write: writeLines(`projects/-work-repo/${ID}.jsonl`),
    },
    "Claude, plain text": {
        type: "claude",
        noise: [],
        message: (text) => ({
            type: "user",
            isSidechain: false,
            message: { role: "user", content: text },
        }),
        write: writeLines(`projects/-work-repo/${ID}.jsonl`),
    },
    Codex: {
        type: "codex",
        noise: [
            { type: "session_meta", payload: { id: ID } },
            {
                type: "response_item",
                payload: {
                    type: "message",
                    role: "developer",
                    content: [{ type: "input_text", text: "You are Codex" }],
                },
            },
            {
                type: "response_item",
                payload: {
                    type: "message",
                    role: "user",
                    content: [
                        { type: "input_text", text: "# AGENTS.md instructions\n\nBe nice" },
                        {
                            type: "input_text",
                            text: "<environment_context>x</environment_context>",
                        },
                    ],
                },
            },
            {
                type: "response_item",
                payload: {
                    type: "message",
                    role: "user",
                    content: [{ type: "input_text", text: "Something injected later" }],
                    internal_chat_message_metadata_passthrough: {
                        content_item_kinds: ["environments.other"],
                    },
                },
            },
        ],
        message: (text) => ({
            type: "response_item",
            payload: {
                type: "message",
                role: "user",
                content: [{ type: "input_text", text }],
                internal_chat_message_metadata_passthrough: { content_item_kinds: ["user.text"] },
            },
        }),
        write: writeLines(`sessions/2026/12/22/rollout-2026-12-22T10-00-00-${ID}.jsonl`),
    },
    "Codex, before it named its parts": {
        type: "codex",
        noise: [{ type: "session_meta", payload: { id: ID } }],
        message: (text) => ({
            type: "response_item",
            payload: { type: "message", role: "user", content: [{ type: "input_text", text }] },
        }),
        write: writeLines(`sessions/2026/12/22/rollout-2026-12-22T10-00-00-${ID}.jsonl`),
    },
    Pi: {
        type: "pi",
        noise: [
            { type: "session", version: 3 },
            { type: "message", message: { role: "assistant", content: [] } },
        ],
        message: (text) => ({
            type: "message",
            message: { role: "user", content: [{ type: "text", text }] },
        }),
        write: writeLines("chat.jsonl"),
    },
    Kimi: {
        type: "kimi",
        id: `session_${ID}`,
        noise: [
            { type: "metadata" },
            {
                type: "turn.prompt",
                origin: { kind: "system" },
                input: [{ type: "text", text: "Not typed" }],
            },
        ],
        message: (text) => ({
            type: "turn.prompt",
            origin: { kind: "user" },
            input: [{ type: "text", text }],
        }),
        write: writeLines(`sessions/wd_repo/session_${ID}/agents/main/wire.jsonl`),
    },
    Antigravity: {
        type: "antigravity",
        noise: [
            { display: "Before it had an id", workspace: "/work/repo" },
            { display: "Another chat", conversationId: "other" },
            { display: "settings", conversationId: ID, type: "slash_command" },
        ],
        message: (text) => ({ display: text, conversationId: ID }),
        write: writeLines("history.jsonl"),
    },
    OpenCode: {
        type: "opencode",
        noise: [
            { type: "system", data: { text: "You are OpenCode" } },
            { type: "synthetic", data: { text: "Continue" } },
        ],
        message: (text) => ({ type: "user", data: { text, files: [] } }),
        write: (home, records) =>
            writeOpenCode(
                home,
                [
                    "CREATE TABLE session_message (session_id text, type text, seq integer, data text)",
                ],
                (db) => {
                    const add = db.query("INSERT INTO session_message VALUES (?, ?, ?, ?)");
                    add.run("other", "user", 0, JSON.stringify({ text: "Another chat" }));
                    (records as Array<{ type: string; data: unknown }>).forEach((record, seq) =>
                        add.run(ID, record.type, seq, JSON.stringify(record.data)),
                    );
                },
            ),
    },
    "OpenCode 1": {
        type: "opencode",
        noise: [
            { role: "assistant", part: { type: "text", text: "Hello" } },
            { role: "user", part: { type: "text", text: "Continue", synthetic: true } },
            { role: "user", part: { type: "compaction" } },
        ],
        message: (text) => ({ role: "user", part: { type: "text", text } }),
        write: (home, records) =>
            writeOpenCode(
                home,
                [
                    "CREATE TABLE message (id text, session_id text, time_created integer, data text)",
                    "CREATE TABLE part (id text, message_id text, data text)",
                ],
                (db) => {
                    (records as Array<{ role: string; part: unknown }>).forEach((record, i) => {
                        db.query("INSERT INTO message VALUES (?, ?, ?, ?)").run(
                            `m${i}`,
                            ID,
                            i,
                            JSON.stringify({ role: record.role }),
                        );
                        db.query("INSERT INTO part VALUES (?, ?, ?)").run(
                            `p${i}`,
                            `m${i}`,
                            JSON.stringify(record.part),
                        );
                    });
                },
            ),
    },
};

describe("the first message in an agent's own files", () => {
    let homeDir: string;
    beforeEach(async () => {
        homeDir = await mkdtemp(join(tmpdir(), "taskflow-first-message-"));
    });
    afterEach(() => rm(homeDir, { recursive: true, force: true }));

    for (const [name, fixture] of Object.entries(FIXTURES)) {
        const read = () =>
            readFirstNativeMessage(
                fixture.type,
                fixture.type === "pi" ? join(homeDir, "chat.jsonl") : (fixture.id ?? ID),
                { homeDir },
            );

        it(`${name}: is the first one somebody typed`, async () => {
            await fixture.write(homeDir, [
                ...fixture.noise,
                fixture.message("/model opus"),
                fixture.message(TEXT),
                fixture.message("The second"),
            ]);
            expect(await read()).toBe(TEXT);
        });

        it(`${name}: is null before there is one, and without the file`, async () => {
            expect(await read()).toBeNull();
            await fixture.write(homeDir, fixture.noise);
            expect(await read()).toBeNull();
        });
    }

    it("skips a torn line", async () => {
        const path = join(homeDir, "chat.jsonl");
        const message = { type: "message", message: { role: "user", content: "Hello there" } };
        await writeFile(path, `{"type":"mess\n${JSON.stringify(message)}`);
        expect(await readFirstNativeMessage("pi", path, { homeDir })).toBe("Hello there");
    });

    it("keeps the user's own markup, and drops what Claude adds", async () => {
        const claude = async (content: string) => {
            await FIXTURES.Claude.write(homeDir, [FIXTURES.Claude.message(content)]);
            return readFirstNativeMessage("claude", ID, { homeDir });
        };
        for (const text of ["<div>Why?</div>", "<my-widget>Why?</my-widget>", "<a_b>1</a_b>"]) {
            expect(await claude(text)).toBe(text);
        }
        const reminder = '<system-reminder id="1">Mind the rules</system-reminder>';
        expect(await claude(`${reminder}\n Fix it `)).toBe("Fix it");
        expect(await claude(reminder)).toBeNull();

        const text = "<skill>Why does it fail?</skill>";
        // Codex says that the user wrote it.
        await FIXTURES.Codex.write(homeDir, [FIXTURES.Codex.message(text)]);
        expect(await readFirstNativeMessage("codex", ID, { homeDir })).toBe(text);
        await FIXTURES.Pi.write(homeDir, [FIXTURES.Pi.message(text)]);
        const path = join(homeDir, "chat.jsonl");
        expect(await readFirstNativeMessage("pi", path, { homeDir })).toBe(text);
    });

    it("finds OpenCode's database where the environment says", async () => {
        await FIXTURES.OpenCode.write(homeDir, [FIXTURES.OpenCode.message("Hello there")]);
        const { OPENCODE_DB, XDG_DATA_HOME } = process.env;
        try {
            process.env.OPENCODE_DB = join(homeDir, "opencode.db");
            expect(await readFirstNativeMessage("opencode", ID, {})).toBe("Hello there");
            delete process.env.OPENCODE_DB;
            process.env.XDG_DATA_HOME = homeDir;
            const dataDir = join(homeDir, "opencode");
            await FIXTURES.OpenCode.write(dataDir, [FIXTURES.OpenCode.message("From XDG")]);
            expect(await readFirstNativeMessage("opencode", ID, {})).toBe("From XDG");
        } finally {
            if (OPENCODE_DB === undefined) delete process.env.OPENCODE_DB;
            else process.env.OPENCODE_DB = OPENCODE_DB;
            if (XDG_DATA_HOME === undefined) delete process.env.XDG_DATA_HOME;
            else process.env.XDG_DATA_HOME = XDG_DATA_HOME;
        }
    });

    it("reads from Kimi what the user wrote, not the instructions typed in with it", async () => {
        const prompt = "Find the failing login test\n\n---\n\nStack trace follows";
        const { initialInput } = buildAgentLaunchSpec(
            "kimi",
            prompt,
            "/skills/SKILL.md",
            undefined,
            "The project's own rules\n\n---\n\nMore",
        );
        expect(initialInput).toContain("own rules");
        const id = "session_1";
        await writeLines(`sessions/work/${id}/agents/main/wire.jsonl`)(homeDir, [
            {
                type: "turn.prompt",
                origin: { kind: "user" },
                input: [{ type: "text", text: initialInput }],
            },
        ]);
        expect(await readFirstNativeMessage("kimi", id, { homeDir })).toBe(prompt);
    });
});

describe("the first message in an SDK transcript", () => {
    const upsert = (item: unknown) =>
        JSON.stringify({ v: 1, event: { type: "item.upsert", item } });

    it("is the first user message with text that is no command", () => {
        const records = [
            "{torn",
            JSON.stringify({ v: 1, kind: "queue.checkpoint" }),
            upsert({ kind: "assistant_message", text: "Hi" }),
            upsert({ kind: "user_message", text: "", attachments: [{ id: "image" }] }),
            upsert({ kind: "user_message", text: "/compact" }),
            upsert({ kind: "user_message", text: "<skill>Why does it fail?</skill>" }),
            upsert({ kind: "user_message", text: "Another" }),
        ];
        expect(firstMessageFromTranscript(records)).toBe("<skill>Why does it fail?</skill>");
        expect(firstMessageFromTranscript(records.slice(0, 5))).toBeNull();
    });

    it("is found when the message was too long for one record", () => {
        const delta = (itemId: string, text: string) =>
            JSON.stringify({
                v: 1,
                event: { type: "item.delta", itemId, field: "text", delta: text },
            });
        const records = [
            upsert({ id: "u1", kind: "user_message", text: "" }),
            delta("a1", "An answer"),
            delta("u1", "A very long"),
            delta("u1", " message"),
            upsert({ id: "u2", kind: "user_message", text: "Another" }),
        ];
        expect(firstMessageFromTranscript(records)).toBe("A very long");
    });
});
