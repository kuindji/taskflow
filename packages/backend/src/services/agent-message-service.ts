import {
    alertTaskTitle,
    isAgentType,
    MASTER_WORKSPACE_TITLE,
    type AgentChatInfo,
    type AgentChatMessages,
    type AgentChatState,
    type AgentMessageOutcome,
    type AgentMessageResult,
    type SessionRef,
} from "@taskflow/shared";
import { ConflictError, NotFoundError } from "./errors";
import type { PtyManager } from "./pty-manager";
import {
    QueueFullError,
    UnconfirmedDeliveryError,
    type ChatActivity,
    type SdkSessionManager,
} from "./sdk/sdk-session-manager";
import type { TaskStore } from "./task-store";
import type { TrayStateTracker } from "./tray-state-tracker";

const AGENT_MESSAGE_MAX_BYTES = 16 * 1024;

/** `failed` brings its own text. */
const MESSAGES: Record<Exclude<AgentMessageOutcome, "failed">, string> = {
    started: "The chat was idle. Your message started a turn.",
    delivered: "Your message went into the running turn.",
    queued: "The chat gets the message when its turn ends.",
    "queued-restart": "Taskflow is about to restart. The message goes out afterwards.",
    "queued-paused": "The chat's queue is paused. It gets the message when the user resumes it.",
    "queued-user": "The chat waits for the user. It gets the message after that.",
    "queued-stopped":
        "The user stopped this chat. It gets the message when the user goes on with it.",
    "queue-full": "The chat's queue is full. The message wasn't sent.",
    "too-long": "The message is too long. The limit is 16 KB.",
    empty: "The message is empty.",
    "not-ready": "The chat isn't ready yet. Try again in a moment.",
    closed: "The chat is closed.",
    "cannot-receive": "This session can't receive messages.",
    self: "That is your own chat.",
    unconfirmed:
        "It isn't certain that the chat got the message. Read the chat before you send it again.",
};

const ERRORS: ReadonlySet<AgentMessageOutcome> = new Set([
    "queue-full",
    "too-long",
    "empty",
    "not-ready",
    "closed",
    "cannot-receive",
    "self",
    "unconfirmed",
    "failed",
]);

/** Whether the message didn't arrive, or may not have. */
export function isAgentMessageError(outcome: AgentMessageOutcome): boolean {
    return ERRORS.has(outcome);
}

/** The session that asks; null when it didn't say. */
interface AgentCaller {
    sessionId: string | null;
}

export interface AgentMessageService {
    /** The agents that run now, in chats and terminals. */
    list(caller: AgentCaller): Promise<AgentChatInfo[]>;
    /** Rejects with a text for the agent when there is nothing to read. */
    read(chatId: string, opts: { before?: string; limit?: number }): Promise<AgentChatMessages>;
    send(caller: AgentCaller, chatId: string, text: string): Promise<AgentMessageResult>;
}

interface AgentMessageServiceDeps {
    chats: Pick<
        SdkSessionManager,
        | "has"
        | "isLive"
        | "isClosing"
        | "isInternal"
        | "isStopped"
        | "isSendingHeld"
        | "sendPrompt"
        | "readMessages"
    > & {
        listActivity(): Pick<ChatActivity, "sessionId" | "state" | "queueHeld">[];
    };
    ptyManager: Pick<PtyManager, "has">;
    trayStateTracker: Pick<TrayStateTracker, "getSessionStatus">;
    taskStore: Pick<TaskStore, "listTasks" | "listProjects" | "getMasterSessions">;
    findSession: (sessionId: string) => Promise<{ session: SessionRef } | null>;
    /** The chats that the last restart has yet to resume and tell to go on. */
    listResuming: () => string[];
}

const TERMINAL_STATES = {
    working: "working",
    attention: "waiting-for-user",
    idle: "idle",
} as const;

/** Lets the agents that run in this Taskflow see and message each other. */
export function createAgentMessageService(deps: AgentMessageServiceDeps): AgentMessageService {
    const { chats, ptyManager, taskStore } = deps;

    const reply = (outcome: keyof typeof MESSAGES): AgentMessageResult => ({
        outcome,
        message: MESSAGES[outcome],
    });
    const failed = (message: string): AgentMessageResult => ({ outcome: "failed", message });
    const activityOf = (chatId: string) =>
        chats.listActivity().find(({ sessionId }) => sessionId === chatId);

    /** Why a chat can't take a message now. A chat that comes or goes is never "closed". */
    function unavailable(chatId: string): "not-ready" | "closed" | null {
        if (deps.listResuming().includes(chatId) || chats.isClosing(chatId)) return "not-ready";
        if (chats.isLive(chatId)) return null;
        return chats.has(chatId) ? "not-ready" : "closed";
    }

    function queuedOutcome(chatId: string, wasStopped: boolean): keyof typeof MESSAGES {
        // Or stopped while the message was on its way.
        if (wasStopped || chats.isStopped(chatId)) return "queued-stopped";
        const activity = activityOf(chatId);
        if (activity?.state === "needs-you") return "queued-user";
        // Before the restart: a queue on hold stays on hold after it.
        if (activity?.queueHeld) return "queued-paused";
        return chats.isSendingHeld() ? "queued-restart" : "queued";
    }

    async function listRefs(): Promise<
        { session: SessionRef; place: Pick<AgentChatInfo, "workspace" | "task"> }[]
    > {
        const [tasks, projects] = await Promise.all([
            taskStore.listTasks(),
            taskStore.listProjects(),
        ]);
        const projectNames = new Map(projects.map(({ id, name }) => [id, name]));
        const inPlace = (
            sessions: SessionRef[],
            place: Pick<AgentChatInfo, "workspace" | "task">,
        ) => sessions.map((session) => ({ session, place }));
        return [
            ...tasks.flatMap((task) =>
                inPlace(task.sessions, {
                    workspace: projectNames.get(task.projectId) ?? "",
                    task: { id: task.id, title: alertTaskTitle(task) },
                }),
            ),
            ...projects.flatMap(({ name, sessions }) => inPlace(sessions, { workspace: name })),
            ...inPlace(taskStore.getMasterSessions(), { workspace: MASTER_WORKSPACE_TITLE }),
        ];
    }

    /** Null when the session doesn't run. */
    function stateOf(
        { id }: SessionRef,
        activities: ReadonlyMap<string, Pick<ChatActivity, "state">>,
        resuming: ReadonlySet<string>,
    ): AgentChatState | null {
        if (ptyManager.has(id)) return TERMINAL_STATES[deps.trayStateTracker.getSessionStatus(id)];
        if (chats.isClosing(id)) return null;
        if (resuming.has(id)) return "starting";
        const activity = activities.get(id);
        if (!activity) return null;
        if (activity.state === "needs-you") return "waiting-for-user";
        return activity.state ?? (chats.isStopped(id) ? "stopped" : "idle");
    }

    return {
        async list(caller) {
            const refs = await listRefs();
            const activities = new Map(chats.listActivity().map((chat) => [chat.sessionId, chat]));
            const resuming = new Set(deps.listResuming());
            // By id: a chat that is being moved is in two places for a moment.
            const agents = new Map<string, AgentChatInfo>();
            for (const { session, place } of refs) {
                const { id, type, label } = session;
                if (!isAgentType(type) || session.internal || session.remoteControl) continue;
                const state = stateOf(session, activities, resuming);
                if (state === null) continue;
                agents.set(id, {
                    id,
                    name: label,
                    agent: type,
                    ...place,
                    state,
                    canReceive: !ptyManager.has(id),
                    ...(id === caller.sessionId ? { self: true } : {}),
                });
            }
            return [...agents.values()];
        },

        async read(chatId, opts) {
            const found = await deps.findSession(chatId);
            if (!found) throw new NotFoundError("There is no open chat with this ID.");
            if (found.session.mode !== "sdk") {
                throw new ConflictError(
                    "This session isn't a chat, so its messages can't be read.",
                );
            }
            return chats.readMessages(chatId, opts);
        },

        async send({ sessionId: callerId }, chatId, text) {
            if (text.trim() === "") return reply("empty");
            if (Buffer.byteLength(text, "utf-8") > AGENT_MESSAGE_MAX_BYTES) {
                return reply("too-long");
            }
            const [caller, target] = await Promise.all([
                callerId === null ? null : deps.findSession(callerId),
                deps.findSession(chatId),
            ]);
            if (callerId === null || !caller) {
                return failed("Your session isn't known to Taskflow.");
            }
            if (callerId === chatId) return reply("self");
            const isInternal = target?.session.internal || chats.isInternal(chatId);
            const isTerminal = ptyManager.has(chatId) || (target && target.session.mode !== "sdk");
            if (isInternal || isTerminal) {
                return reply("cannot-receive");
            }

            // No `await` from here until the send: the chat could change meanwhile.
            const reason = unavailable(chatId);
            if (reason) return reply(reason);
            const wasStopped = chats.isStopped(chatId);
            try {
                const { disposition } = await chats.sendPrompt(chatId, text, undefined, {
                    mode: "steer",
                    sender: {
                        sessionId: callerId,
                        label: caller.session.label.trim() || caller.session.type,
                        canReply: chats.isLive(callerId) && !chats.isInternal(callerId),
                    },
                });
                if (disposition === "queued") return reply(queuedOutcome(chatId, wasStopped));
                return reply(disposition === "steered" ? "delivered" : "started");
            } catch (error) {
                if (error instanceof QueueFullError) return reply("queue-full");
                if (error instanceof UnconfirmedDeliveryError) return reply("unconfirmed");
                const gone = unavailable(chatId);
                if (gone) return reply(gone);
                return failed(error instanceof Error ? error.message : String(error));
            }
        },
    };
}
