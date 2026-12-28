import { isSdkSlashCommandPrompt } from "@taskflow/shared";
import type { AgentType } from "@taskflow/shared";
import type { Database } from "bun:sqlite";
import { join } from "path";
import { withoutKimiInstructions } from "./internal-agent-skill";
import { antigravityHome, findConversationFile, openCodeDbPath } from "./native-session-discovery";
import { queryReadOnly } from "./read-only-db";
import { readLines } from "./read-lines";
import { readSenderLine } from "./sdk/agent-message";

type JsonRecord = Record<string, unknown>;

/** What these agents put into messages of the user, as `<tag>…</tag>`. */
const CLAUDE_TAGS = tagsPattern([
    "bash-input",
    "bash-stderr",
    "bash-stdout",
    "command-args",
    "command-message",
    "command-name",
    "ide_opened_file",
    "ide_selection",
    "local-command-caveat",
    "local-command-stderr",
    "local-command-stdout",
    "system-reminder",
    "task-notification",
    "teammate-message",
]);
const CODEX_TAGS = tagsPattern([
    "environment_context",
    "image",
    "skill",
    "subagent_notification",
    "turn_aborted",
    "user_action",
    "user_instructions",
    "user_shell_command",
]);

function tagsPattern(tags: string[]): RegExp {
    return new RegExp(`<(${tags.join("|")})(?:\\s[^>]*)?>[\\s\\S]*?</\\1>`, "g");
}

/** Whether a chat can be named after this: text that is no command. */
export function isNamingText(text: string): boolean {
    return text.trim() !== "" && !isSdkSlashCommandPrompt(text);
}

function asRecord(value: unknown): JsonRecord {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? (value as JsonRecord)
        : {};
}

function parseRecord(line: string): JsonRecord {
    try {
        return asRecord(JSON.parse(line));
    } catch {
        // Torn, or still being written.
        return {};
    }
}

/** The text of a message whose content is a string or a list of typed parts. */
function contentText(content: unknown, partType = "text"): string | null {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return null;
    const texts = content.map(asRecord).flatMap((part) => {
        return part.type === partType && typeof part.text === "string" ? part.text : [];
    });
    return texts.join("\n") || null;
}

function claudeText(record: JsonRecord): string | null {
    if (record.type !== "user" || record.isSidechain === true || record.isMeta === true) {
        return null;
    }
    return contentText(asRecord(record.message).content)?.replace(CLAUDE_TAGS, "") ?? null;
}

/** Codex sends its instructions and its environment as messages of the user, too. */
function codexText(record: JsonRecord): string | null {
    const payload = asRecord(record.payload);
    if (payload.type !== "message" || payload.role !== "user") return null;
    const kinds = asRecord(payload.internal_chat_message_metadata_passthrough).content_item_kinds;
    const parts: unknown[] = Array.isArray(payload.content) ? payload.content : [];
    const written = parts.flatMap((part, index) => {
        const kind: unknown = Array.isArray(kinds) ? kinds[index] : undefined;
        if (typeof kind === "string") return kind.startsWith("user.") ? [part] : [];
        // From before Codex named its parts.
        const { type, text } = asRecord(part);
        if (typeof text !== "string" || text.startsWith("# AGENTS.md instructions")) return [];
        return [{ type, text: text.replace(CODEX_TAGS, "") }];
    });
    return contentText(written, "input_text");
}

function piText(record: JsonRecord): string | null {
    const message = asRecord(record.message);
    return record.type === "message" && message.role === "user"
        ? contentText(message.content)
        : null;
}

function kimiText(record: JsonRecord): string | null {
    if (record.type !== "turn.prompt" || asRecord(record.origin).kind !== "user") return null;
    const text = contentText(record.input);
    return text && withoutKimiInstructions(text);
}

async function firstInFile(
    path: string,
    textOf: (record: JsonRecord) => string | null,
): Promise<string | null> {
    for await (const line of readLines(path)) {
        const text = textOf(parseRecord(line));
        if (text && isNamingText(text)) return text.trim();
    }
    return null;
}

/** OpenCode keeps chats in `session_message` since version 2, before that in `message` and `part`. */
function firstOpenCodeMessage(db: Database, id: string): string | null {
    const hasTable = (name: string) =>
        db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !==
        null;
    if (hasTable("session_message")) {
        const rows = db.query<{ data: string }, [string]>(
            "SELECT data FROM session_message WHERE session_id = ? AND type = 'user' ORDER BY seq",
        );
        for (const { data } of rows.iterate(id)) {
            const { text } = parseRecord(data);
            if (typeof text === "string" && isNamingText(text)) return text;
        }
    }
    if (hasTable("message") && hasTable("part")) {
        const rows = db.query<{ message: string; part: string }, [string]>(
            `SELECT message.data AS message, part.data AS part
             FROM message JOIN part ON part.message_id = message.id
             WHERE message.session_id = ? ORDER BY message.time_created, message.id, part.id`,
        );
        for (const row of rows.iterate(id)) {
            const part = parseRecord(row.part);
            if (parseRecord(row.message).role !== "user" || part.synthetic === true) continue;
            const text = contentText([part]);
            if (text && isNamingText(text)) return text;
        }
    }
    return null;
}

/**
 * From an SDK transcript: the first user message with text. One too long for a record
 * is stored empty, with its text in the records after it; then this is its first part.
 */
export function firstMessageFromTranscript(records: readonly string[]): string | null {
    const emptyIds = new Set<unknown>();
    for (const line of records) {
        const event = asRecord(parseRecord(line).event);
        const item = asRecord(event.item);
        let text: unknown;
        if (event.type === "item.upsert" && item.kind === "user_message") {
            text = item.text;
            if (text === "") emptyIds.add(item.id);
        } else if (event.type === "item.delta" && emptyIds.delete(event.itemId)) {
            text = event.delta;
        }
        if (typeof text === "string" && isNamingText(text)) return text;
    }
    return null;
}

/** Read only the start of a transcript. A partial message or a follow-up is no substitute
 * for the opening, even if it would be good enough to name the chat. */
export async function readChatStarter(path: string): Promise<string | null> {
    try {
        const prefix = await Bun.file(path)
            .slice(0, 64 * 1024)
            .text();
        for (const line of prefix.split("\n")) {
            if (!line) continue;
            const record = parseRecord(line);
            if (!record.v && !record.event) return null;
            const event = asRecord(record.event);
            if (event.type === "turn.completed" || event.type === "session.usage") return null;
            if (event.type !== "item.upsert") continue;
            const item = asRecord(event.item);
            if (item.kind !== "user_message" || item.sender || item.textTruncated) return null;
            const text = typeof item.text === "string" ? item.text.trim() : "";
            return text.length <= 8192 && isNamingText(text) && !readSenderLine(text) ? text : null;
        }
    } catch {
        // A chat may have moved or been deleted since it was listed.
    }
    return null;
}

/** From the agent's own files. Null when missing, unreadable or without text. Never throws. */
export async function readFirstNativeMessage(
    type: AgentType,
    nativeSessionId: string,
    { homeDir }: { homeDir?: string },
): Promise<string | null> {
    try {
        if (type === "opencode") {
            return queryReadOnly(openCodeDbPath(homeDir), (db) =>
                firstOpenCodeMessage(db, nativeSessionId),
            );
        }
        if (type === "antigravity") {
            // Its conversations are binary, but it keeps what was typed for its own history.
            return await firstInFile(join(antigravityHome(homeDir), "history.jsonl"), (record) =>
                record.conversationId === nativeSessionId &&
                record.type !== "slash_command" &&
                typeof record.display === "string"
                    ? record.display
                    : null,
            );
        }
        const path = await findConversationFile(type, nativeSessionId, homeDir);
        if (!path) return null;
        const textOf = { claude: claudeText, codex: codexText, pi: piText, kimi: kimiText }[type];
        return await firstInFile(path, textOf);
    } catch {
        // Not there yet, or not in the shape this knows: the chat keeps its name.
        return null;
    }
}
