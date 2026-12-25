import { describe, expect, test } from "bun:test";
import type { SdkMessageSender } from "@taskflow/shared";
import { parseMessageSender, readSenderLine, withSenderLine } from "../agent-message";

const sender = (label = "Astra: iPad", canReply = true): SdkMessageSender => ({
    sessionId: "s-astra_1",
    label,
    canReply,
});

describe("the sender line", () => {
    test("names the sender, and says how to answer", () => {
        expect(withSenderLine(sender(), "hi")).toBe(
            '[Taskflow: the agent in chat "Astra: iPad" (s-astra_1) sent this message, not the user. Reply with Taskflow\'s chat_send tool.]\n\nhi',
        );
        expect(withSenderLine(sender("Astra: iPad", false), "hi")).toBe(
            '[Taskflow: the agent in chat "Astra: iPad" (s-astra_1) sent this message, not the user. It runs in a terminal and can\'t receive a reply.]\n\nhi',
        );
    });

    test("comes off again, whatever the name", () => {
        const labels = [
            "Astra: iPad",
            'Fix "iPad" [layout]',
            "a\nb",
            "a\u2028b",
            "back\\slash",
            "ends in \\",
            ")",
            "",
            '" (x) sent this message, not the user. It runs in a terminal',
        ];
        for (const label of labels) {
            for (const canReply of [true, false]) {
                const from = sender(label, canReply);
                expect(readSenderLine(withSenderLine(from, "hi"))).toEqual({
                    sender: from,
                    text: "hi",
                });
            }
        }
    });

    test("leaves the text as it was, also over several lines", () => {
        for (const text of ["one\n\ntwo\n", "\n\nstarts empty", "/compact"]) {
            expect(readSenderLine(withSenderLine(sender(), text))?.text).toBe(text);
        }
    });

    test("keeps a slash command from being one", () => {
        expect(withSenderLine(sender(), "/compact").startsWith("/")).toBe(false);
    });

    test("isn't added to the owner's own message", () => {
        expect(withSenderLine(undefined, "hi")).toBe("hi");
    });

    test("isn't found in other text", () => {
        const line = withSenderLine(sender(), "hi");
        for (const text of [
            "hi",
            "",
            `look: ${line}`,
            `\n${line}`,
            line.replace('"Astra: iPad"', '"Astra: \\iPad"'),
            line.replace('"Astra: iPad"', "Astra"),
            line.replace("\n\n", "\n"),
        ]) {
            expect(readSenderLine(text)).toBeNull();
        }
    });

    test("only the first one is taken off", () => {
        const inner = withSenderLine(sender("someone else"), "hi");
        expect(readSenderLine(withSenderLine(sender(), inner))).toEqual({
            sender: sender(),
            text: inner,
        });
    });
});

describe("a saved sender", () => {
    test("is read back without extra fields", () => {
        expect(parseMessageSender({ ...sender(), more: 1 })).toEqual(sender());
    });

    test("is dropped when it is malformed", () => {
        for (const raw of [
            undefined,
            null,
            "s-astra",
            [],
            { ...sender(), sessionId: "" },
            { ...sender(), label: 1 },
            { sessionId: "s", label: "x" },
        ]) {
            expect(parseMessageSender(raw)).toBeUndefined();
        }
    });
});
