import { describe, expect, test } from "bun:test";
import {
    isOwnToolName,
    type AgentChatInfo,
    type AgentChatMessages,
    type AgentMessageOutcome,
    type AgentMessageResult,
} from "@taskflow/shared";
import type { AgentMessageService } from "../../agent-message-service";
import { NotFoundError } from "../../errors";
import { chatTools } from "../chat-tools";
import type { McpToolResult } from "../json-rpc";

const signal = new AbortController().signal;
const CHAT: AgentChatInfo = {
    id: "a",
    name: "Astra",
    agent: "codex",
    workspace: "Taskflow",
    state: "idle",
    canReceive: true,
};
const PAGE: AgentChatMessages = {
    messages: [{ id: "m1", at: "2026-12-25T10:00:00.000Z", from: "user", text: "Go" }],
    olderBefore: "m1",
};

function setup(over: Partial<AgentMessageService> = {}) {
    const calls: unknown[][] = [];
    const service: AgentMessageService = {
        list: async (...args) => {
            calls.push(["list", ...args]);
            return [CHAT];
        },
        read: async (...args) => {
            calls.push(["read", ...args]);
            return PAGE;
        },
        send: async (...args) => {
            calls.push(["send", ...args]);
            return { outcome: "started", message: "Started." };
        },
        ...over,
    };
    const tools = new Map(chatTools(service).map((tool) => [tool.name, tool]));
    const call = (name: string, args: unknown) => {
        const tool = tools.get(name);
        if (!tool) throw new Error(`No tool ${name}`);
        return tool.call("me", args, { signal });
    };
    return { tools, calls, call };
}

const ok = (value: object): McpToolResult => ({
    structuredContent: { ...value },
    content: [{ type: "text", text: JSON.stringify(value) }],
});

describe("the chat tools", () => {
    test("are Taskflow's own, so no agent asks the owner about them", () => {
        const { tools } = setup();
        expect([...tools.keys()]).toEqual(["chat_list", "chat_read", "chat_send"]);
        for (const name of tools.keys()) {
            expect(isOwnToolName(`mcp__taskflow__${name}`)).toBe(true);
        }
    });

    test("say which of them only read", () => {
        const { tools } = setup();
        const readOnly = [...tools.values()].map(({ annotations }) => annotations.readOnlyHint);
        expect(readOnly).toEqual([true, true, false]);
        for (const { annotations } of tools.values()) {
            expect(annotations.destructiveHint).toBe(false);
        }
    });

    test("tell the sender not to wait, and that another agent can't approve", () => {
        const { tools } = setup();
        const description = tools.get("chat_send")?.description;
        expect(description).toContain("don't wait or poll");
        expect(description).toContain("not the user's approval");
    });

    test("pass on who calls", async () => {
        const { call, calls } = setup();
        expect(await call("chat_list", undefined)).toEqual(ok({ chats: [CHAT] }));
        expect(await call("chat_read", { chatId: "a" })).toEqual(ok(PAGE));
        await call("chat_read", { chatId: "a", before: "m9", limit: 3 });
        expect(await call("chat_send", { chatId: "a", message: " hi\n" })).toEqual(
            ok({ outcome: "started", message: "Started." }),
        );
        expect(calls).toEqual([
            ["list", { sessionId: "me" }],
            ["read", "a", { before: undefined, limit: undefined }],
            ["read", "a", { before: "m9", limit: 3 }],
            ["send", { sessionId: "me" }, "a", " hi\n"],
        ]);
    });

    const wrong: [string, unknown][] = [
        ["chat_read", undefined],
        ["chat_read", {}],
        ["chat_read", { chatId: 1 }],
        ["chat_read", { chatId: "a", before: 2 }],
        ["chat_read", { chatId: "a", limit: "3" }],
        ["chat_read", { chatId: "a", limit: 0 }],
        ["chat_read", { chatId: "a", limit: 1.5 }],
        ["chat_send", null],
        ["chat_send", { chatId: "a" }],
        ["chat_send", { message: "hi" }],
        ["chat_send", { chatId: "", message: "hi" }],
        ["chat_send", { chatId: "a", message: ["hi"] }],
    ];
    test.each(wrong)("%s refuses %j with an error the agent can read", async (name, args) => {
        const { call, calls } = setup();
        const result = await call(name, args);
        expect(result.isError).toBe(true);
        expect(JSON.stringify(result.content)).toContain("Provide ");
        expect(calls).toEqual([]);
    });

    const outcomes: [AgentMessageOutcome, boolean][] = [
        ["started", false],
        ["delivered", false],
        ["queued", false],
        ["queued-restart", false],
        ["queued-paused", false],
        ["queued-user", false],
        ["queued-stopped", false],
        ["queue-full", true],
        ["too-long", true],
        ["empty", true],
        ["not-ready", true],
        ["closed", true],
        ["cannot-receive", true],
        ["self", true],
        ["unconfirmed", true],
        ["failed", true],
    ];
    test.each(outcomes)("chat_send with outcome %s: error %p", async (outcome, isError) => {
        const sent: AgentMessageResult = { outcome, message: "Why." };
        const result = await setup({ send: async () => sent }).call("chat_send", {
            chatId: "a",
            message: "hi",
        });
        expect(result).toEqual({ ...ok(sent), ...(isError ? { isError } : {}) });
    });

    test("a chat that can't be read is an error with the reason", async () => {
        const read = () => Promise.reject(new NotFoundError("There is no open chat."));
        expect(await setup({ read }).call("chat_read", { chatId: "x" })).toEqual({
            isError: true,
            content: [{ type: "text", text: "There is no open chat." }],
        });
    });
});
