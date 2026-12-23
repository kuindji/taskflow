import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { SdkSecretRequestItem, SecretRequestReply } from "@taskflow/shared";
import { SdkSecretRequestCard } from "./SdkSecretRequestCard";

// @ts-expect-error react act env flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: (() => void)[] = [];

afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
    document.body.innerHTML = "";
});

function request(overrides?: Partial<SdkSecretRequestItem>): SdkSecretRequestItem {
    return {
        id: "secret-1",
        turnId: "turn-1",
        createdAt: "2026-12-23T00:00:00.000Z",
        kind: "secret_request",
        label: "OPENAI_API_KEY",
        reason: "Needed to run the transcription test. Get it at https://platform.openai.com/api-keys.",
        status: "pending",
        ...overrides,
    };
}

function mount(item: SdkSecretRequestItem, answer: () => Promise<void> = () => Promise.resolve()) {
    const replies: { requestId: string; reply: SecretRequestReply }[] = [];
    const opened: string[] = [];
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
        root.render(
            <SdkSecretRequestCard
                request={item}
                onAnswer={(requestId, reply) => {
                    replies.push({ requestId, reply });
                    return answer();
                }}
                onOpenUrl={(url) => opened.push(url)}
            />,
        );
    });
    cleanups.push(() => act(() => root.unmount()));
    const inputs = () => Array.from(container.querySelectorAll("input"));
    const input = (index = 0) => {
        const found = inputs()[index];
        if (!found) throw new Error(`no input ${index}`);
        return found;
    };
    const button = (name: string) => {
        const found = Array.from(container.querySelectorAll("button")).find(
            (b) => (b.getAttribute("aria-label") ?? b.textContent) === name,
        );
        if (!found) throw new Error(`no button ${name}`);
        return found;
    };
    return {
        container,
        replies,
        opened,
        inputs,
        button,
        input,
        type(text: string, index = 0) {
            const setter = Object.getOwnPropertyDescriptor(
                window.HTMLInputElement.prototype,
                "value",
            )?.set;
            act(() => {
                setter?.call(input(index), text);
                input(index).dispatchEvent(new Event("input", { bubbles: true }));
            });
        },
        async click(name: string) {
            await act(async () => {
                button(name).click();
                await Promise.resolve();
            });
        },
    };
}

const FIELDS = [
    { name: "email", label: "Email", secret: false },
    { name: "password", label: "Password" },
    { name: "otp", label: "Backup code", optional: true },
];

describe("SdkSecretRequestCard", () => {
    test("says what is asked for, why, and that it stays out of the chat", () => {
        const { container } = mount(request());
        expect(container.textContent).toContain("OPENAI_API_KEY");
        expect(container.textContent).toContain(
            "Needed to run the transcription test. Get it at platform.openai.com",
        );
        const access = container.querySelector(
            '[title="Kept out of the chat, in a private file this agent\'s commands can read for 24 hours"]',
        );
        expect(access?.textContent).toBe("Agent access for 24h");
    });

    test("the link opens through the host, with its whole address", () => {
        const { container, opened } = mount(request());
        const link = container.querySelector("a");
        let cancelled = false;
        act(() => {
            const click = new MouseEvent("click", { bubbles: true, cancelable: true });
            link?.dispatchEvent(click);
            cancelled = click.defaultPrevented;
        });
        expect(opened).toEqual(["https://platform.openai.com/api-keys"]);
        expect(cancelled).toBe(true);
    });

    test("a single value is masked, labelled by the title and kept from password managers", () => {
        const { container, input } = mount(request());
        const label = container.querySelector("label");
        expect(label?.textContent).toBe("OPENAI_API_KEY");
        expect(label?.htmlFor).toBe(input().id);
        expect(input().type).toBe("password");
        expect(input().placeholder).toBe("Paste the secret");
        expect(input().getAttribute("autocomplete")).toBe("off");
        expect(input().getAttribute("spellcheck")).toBe("false");
        expect(input().hasAttribute("data-1p-ignore")).toBe(true);
        expect(input().getAttribute("data-lpignore")).toBe("true");
        expect(input().hasAttribute("data-bwignore")).toBe(true);
    });

    test("can be shown and hidden again, with the caret where it was", async () => {
        const { input, type, button, click } = mount(request());
        type("made-up-value");
        input().focus();
        input().setSelectionRange(3, 5);
        expect(button("Show OPENAI_API_KEY").getAttribute("aria-pressed")).toBe("false");
        await click("Show OPENAI_API_KEY");
        expect(input().type).toBe("text");
        expect(button("Show OPENAI_API_KEY").getAttribute("aria-pressed")).toBe("true");
        expect([input().selectionStart, input().selectionEnd]).toEqual([3, 5]);
        expect(document.activeElement).toBe(input());
        await click("Show OPENAI_API_KEY");
        expect(input().type).toBe("password");
    });

    test("sends the typed value, once", async () => {
        const { container, type, button, replies } = mount(request(), () => new Promise(() => {}));
        expect(button("Save").disabled).toBe(true);
        type("made-up-value");
        expect(button("Save").disabled).toBe(false);
        await act(async () => {
            const form = container.querySelector("form");
            // Enter and a click, before React has drawn again.
            form?.requestSubmit();
            form?.requestSubmit();
            await Promise.resolve();
        });
        expect(replies).toEqual([
            {
                requestId: "secret-1",
                reply: { type: "save", values: { value: "made-up-value" } },
            },
        ]);
    });

    test("several fields: each with its label, saved without the empty optional one", async () => {
        const { container, inputs, type, button, click, replies } = mount(
            request({ label: "Login", fields: FIELDS }),
        );
        expect(Array.from(container.querySelectorAll("label"), (l) => l.textContent)).toEqual([
            "Email",
            "Password",
            "Backup code (optional)",
        ]);
        expect(inputs().map((i) => i.type)).toEqual(["text", "password", "password"]);
        type("me@example.com", 0);
        expect(button("Save").disabled).toBe(true);
        type("made-up-value", 1);
        expect(button("Save").disabled).toBe(false);
        await click("Save");
        expect(replies.map(({ reply }) => reply)).toEqual([
            { type: "save", values: { email: "me@example.com", password: "made-up-value" } },
        ]);
    });

    test("while it is sent the fields are empty and off; a failure puts the text back", async () => {
        let fail: (error: Error) => void = () => {};
        const { container, input, type, button, click } = mount(
            request(),
            () =>
                new Promise((_, reject) => {
                    fail = reject;
                }),
        );
        type("made-up-value");
        await click("Save");
        expect(input().value).toBe("");
        expect(input().disabled).toBe(true);
        expect(button("Decline").disabled).toBe(true);

        await act(async () => {
            fail(new Error("The answer couldn't be saved (ENOSPC)."));
            await Promise.resolve();
        });
        expect(input().value).toBe("made-up-value");
        expect(input().disabled).toBe(false);
        expect(container.querySelector("[role='alert']")?.textContent).toBe(
            "The answer couldn't be saved (ENOSPC).",
        );
        expect(input().getAttribute("aria-describedby")).toBe(
            container.querySelector("[role='alert']")?.id ?? "",
        );
    });

    test("Decline sends no value", async () => {
        const { type, click, replies } = mount(request());
        type("made-up-value");
        await click("Decline");
        expect(replies).toEqual([{ requestId: "secret-1", reply: { type: "decline" } }]);
    });

    test("an unconfirmed answer can be sent again or dismissed", async () => {
        const { container, inputs, click, replies } = mount(
            request({ status: "saved", delivery: "unconfirmed" }),
        );
        expect(container.textContent).toContain("OPENAI_API_KEY");
        expect(container.textContent).toContain("This may not have reached the agent.");
        expect(inputs()).toEqual([]);
        await click("Send again");
        await click("Dismiss");
        expect(replies.map(({ reply }) => reply)).toEqual([
            { type: "resend" },
            { type: "dismiss" },
        ]);
    });
});
