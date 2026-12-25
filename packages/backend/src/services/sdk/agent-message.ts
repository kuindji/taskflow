// Ported from t3code (MIT): withMessageSenderNote in packages/contracts/src/orchestrationV2.ts at 6d49115c (reworded).
import type { SdkMessageSender } from "@taskflow/shared";

const REPLY = "Reply with Taskflow's chat_send tool.";
const NO_REPLY = "It runs in a terminal and can't receive a reply.";

const JSON_STRING = String.raw`"(?:[^"\\\r\n]|\\.)*"`;
const REPLIES = [REPLY, NO_REPLY].join("|").replaceAll(".", "\\.");
const SENDER_LINE = new RegExp(
    String.raw`^\[Taskflow: the agent in chat (${JSON_STRING}) \(([\w-]+)\) sent this message, not the user\. (${REPLIES})\]\r?\n\r?\n`,
);

/** What the receiving agent gets: the text, below a line that names the agent that wrote it. */
export function withSenderLine(sender: SdkMessageSender | undefined, text: string): string {
    if (!sender) return text;
    const { sessionId, label, canReply } = sender;
    return `[Taskflow: the agent in chat ${JSON.stringify(label)} (${sessionId}) sent this message, not the user. ${canReply ? REPLY : NO_REPLY}]\n\n${text}`;
}

/** The sender and the text of a message from `withSenderLine`, or null for any other text. */
export function readSenderLine(text: string): { sender: SdkMessageSender; text: string } | null {
    const match = SENDER_LINE.exec(text);
    if (!match) return null;
    const [line, quotedLabel, sessionId, reply] = match;
    let label: unknown;
    try {
        label = JSON.parse(quotedLabel);
    } catch {
        return null;
    }
    if (typeof label !== "string") return null;
    return {
        sender: { sessionId, label, canReply: reply === REPLY },
        text: text.slice(line.length),
    };
}

/** A sender from a saved record; undefined when it is missing or malformed. */
export function parseMessageSender(raw: unknown): SdkMessageSender | undefined {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
    const { sessionId, label, canReply } = raw as Record<string, unknown>;
    if (typeof sessionId !== "string" || sessionId === "") return undefined;
    if (typeof label !== "string" || typeof canReply !== "boolean") return undefined;
    return { sessionId, label, canReply };
}
