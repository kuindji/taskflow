import { isAgentType } from "@taskflow/shared";
import type { Project, SessionOwnerRef, Task } from "@taskflow/shared";
import { config } from "../config";
import type { BuiltinActionRunner } from "./builtin-action-runner";
import { isNamingText, readFirstNativeMessage } from "./first-message";
import type { FoundChat } from "./session-lifecycle";
import type { TaskStore } from "./task-store";

const MAX_MESSAGE_LENGTH = 2_000;
const MAX_NAME_LENGTH = 80;
const MAX_FALLBACK_LENGTH = 60;
/** A task that another instance is writing can't be read for a moment. */
const LOOKS = 5;
const LOOK_AGAIN_MS = 200;

interface ChatNamerDeps {
    /** The chat, open or in history. */
    findChat: (sessionId: string) => Promise<FoundChat | null>;
    /** Stores the name unless the chat got another one meanwhile. */
    applyLabel: (sessionId: string, label: string) => Promise<boolean>;
    taskStore: Pick<TaskStore, "getTask" | "getProject">;
    builtinActionRunner: BuiltinActionRunner;
    readFirstNativeMessage?: typeof readFirstNativeMessage;
    /** Told about work nobody waits for. */
    track?: (work: Promise<void>) => Promise<void>;
}

/** Names chats that still have their default name, after the first message sent in them. */
interface ChatNamer {
    /** A message of the user. Ignored unless it is the first one with text. */
    noteMessage: (sessionId: string, text: string) => void;
    /** A terminal chat whose messages nobody reports: look in its agent's files. */
    nameFromAgentFiles: (sessionId: string) => void;
}

const characters = new Intl.Segmenter(undefined, { granularity: "grapheme" });

interface FileRead {
    /** The first message sent since the read began. */
    next?: string;
    /** Asked for again since: the chat may be in another conversation now. */
    isDue: boolean;
}

/** Cut between characters, so that no emoji is torn in two. */
function cut(text: string, maxLength: number): string {
    if (text.length <= maxLength) return text;
    let end = 0;
    let count = 0;
    for (const { index, segment } of characters.segment(text)) {
        if (count++ === maxLength) break;
        end = index + segment.length;
    }
    return text.slice(0, end).trim();
}

function firstLine(text: string): string {
    return (
        text
            .split("\n")
            .map((line) => line.trim())
            .find(Boolean) ?? ""
    );
}

function cleanName(output: string): string {
    const name = firstLine(output)
        .replace(/^["'`“”]+|["'`“”]+$/g, "")
        .replace(/\.+$/, "")
        .trim();
    return cut(name, MAX_NAME_LENGTH);
}

/**
 * Where the chat is. The naming agent runs in a folder of Taskflow's, and takes that for
 * the chat's project when a message like "continue" names no subject.
 */
function describePlace(task: Task | null, project: Project | null): string {
    const title = task?.title.trim() || null;
    const place = [
        title && `- Task: ${title}`,
        project && `- Project: ${project.name}`,
        project && `- Project folder: ${project.path}`,
    ].filter(Boolean);
    return [
        ...(place.length > 0 ? ["Where the chat is:", ...place, ""] : []),
        "Your current folder is not the chat's project. Its name, path and files have nothing to do with the chat: never use them in the name.",
        project && "The name is shown inside the project, so leave the project's name out.",
        title &&
            'A message like "continue" or "where were we?" is about the task: the name must then say what the task is, not that work is resumed.',
    ]
        .filter((line) => typeof line === "string")
        .join("\n");
}

export function createChatNamer(deps: ChatNamerDeps): ChatNamer {
    const { findChat, applyLabel, taskStore, builtinActionRunner } = deps;
    const readFirstMessage = deps.readFirstNativeMessage ?? readFirstNativeMessage;
    const naming = new Set<string>();
    /** Chats whose files are being read, with the message sent meanwhile: the files go first. */
    const reading = new Map<string, FileRead>();
    /** Chats that have a name, so that later messages cost nothing. */
    const named = new Set<string>();

    /** The chat, if it still waits for a name. */
    async function findUnnamed(sessionId: string) {
        let chat = await findChat(sessionId);
        for (let looks = 1; !chat && looks < LOOKS; looks++) {
            await Bun.sleep(LOOK_AGAIN_MS);
            chat = await findChat(sessionId);
        }
        if (!chat) return null;
        if (chat.ref.labelSource === "default" && isAgentType(chat.ref.type)) return chat;
        named.add(sessionId);
        return null;
    }

    async function findPlace({ taskId, projectId }: SessionOwnerRef) {
        const task = taskId ? await taskStore.getTask(taskId) : null;
        const id = task?.projectId ?? projectId;
        return { task, project: id ? await taskStore.getProject(id) : null };
    }

    async function generate(message: string, owner: SessionOwnerRef): Promise<string> {
        try {
            const { task, project } = await findPlace(owner);
            const output = await builtinActionRunner.runHeadless(
                "builtin:chat-name",
                { message },
                // Some agents keep a conversation of this, so it doesn't run where chats do.
                // In Taskflow's own folder nobody else can leave settings for the agent.
                {
                    project,
                    cwd: config.agentSkillsDir,
                    preface: describePlace(task, project),
                },
            );
            return cleanName(output);
        } catch {
            // The runner logged why.
            return "";
        }
    }

    async function nameAfter(sessionId: string, text: string): Promise<void> {
        const chat = await findUnnamed(sessionId);
        if (!chat) return;
        const message = cut(text.trim(), MAX_MESSAGE_LENGTH);
        const name =
            (await generate(message, chat.owner)) || cut(firstLine(message), MAX_FALLBACK_LENGTH);
        for (let looks = 1; looks <= LOOKS; looks++) {
            try {
                if (await applyLabel(sessionId, name)) {
                    named.add(sessionId);
                    return;
                }
            } catch (error) {
                // The task's file may be in the middle of a sync, and readable again soon.
                if (looks === LOOKS) throw error;
                await Bun.sleep(LOOK_AGAIN_MS);
            }
            if (!(await findUnnamed(sessionId))) return;
        }
    }

    function runInBackground(sessionId: string, work: Promise<void>): void {
        const settled = work.catch((error: unknown) => {
            console.error(`[chat-namer] Failed to name ${sessionId}:`, error);
        });
        void (deps.track?.(settled) ?? settled);
    }

    function noteMessage(sessionId: string, text: string): void {
        if (naming.has(sessionId) || named.has(sessionId) || !isNamingText(text)) return;
        const read = reading.get(sessionId);
        if (read) {
            read.next ??= text;
            return;
        }
        naming.add(sessionId);
        runInBackground(
            sessionId,
            nameAfter(sessionId, text).finally(() => naming.delete(sessionId)),
        );
    }

    async function readFromAgentFiles(sessionId: string): Promise<string | null> {
        const chat = await findUnnamed(sessionId);
        if (!chat || chat.ref.mode === "sdk" || !chat.ref.nativeSessionId) return null;
        const { type, nativeSessionId, agentHomeDir } = chat.ref;
        if (!isAgentType(type)) return null;
        return readFirstMessage(type, nativeSessionId, { homeDir: agentHomeDir });
    }

    async function lookInAgentFiles(sessionId: string): Promise<void> {
        const read: FileRead = { isDue: true };
        reading.set(sessionId, read);
        let earlier: string | null = null;
        try {
            while (read.isDue && !earlier) {
                read.isDue = false;
                earlier = await readFromAgentFiles(sessionId);
            }
        } finally {
            reading.delete(sessionId);
            const text = earlier ?? read.next;
            if (text) noteMessage(sessionId, text);
        }
    }

    return {
        noteMessage,
        nameFromAgentFiles(sessionId) {
            if (naming.has(sessionId) || named.has(sessionId)) return;
            const read = reading.get(sessionId);
            if (read) {
                read.isDue = true;
                return;
            }
            runInBackground(sessionId, lookInAgentFiles(sessionId));
        },
    };
}

export type { ChatNamer };
