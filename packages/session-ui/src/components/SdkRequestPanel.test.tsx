import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type {
    SdkPendingApprovalRequest,
    SdkPendingUserInputRequest,
    SdkSecretRequestItem,
} from "@taskflow/shared";
import type { PanelRequest } from "../requests/request-panel";
import { SdkRequestPanel } from "./SdkRequestPanel";

// @ts-expect-error react act env flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: (() => void)[] = [];

beforeEach(() => {
    jest.useFakeTimers();
});

afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
    document.body.innerHTML = "";
    jest.useRealTimers();
});

const at = (second: number) => `2026-12-24T00:00:0${second}.000Z`;

const question = (id: string, second: number): SdkPendingUserInputRequest => ({
    requestId: id,
    sessionId: "s1",
    turnId: "t1",
    kind: "user_input",
    createdAt: at(second),
    questions: [{ id: "q", question: `Question ${id}?`, options: [{ label: "Yes" }] }],
});
const approval = (id: string, second: number): SdkPendingApprovalRequest => ({
    requestId: id,
    sessionId: "s1",
    turnId: "t1",
    kind: "approval",
    requestKind: "command",
    title: `Approval ${id}`,
    command: `run ${id}`,
    createdAt: at(second),
    options: ["allow_once", "allow_session", "deny"],
});
const key = (
    id: string,
    second: number,
    overrides?: Partial<SdkSecretRequestItem>,
): SdkSecretRequestItem => ({
    id,
    turnId: "t1",
    createdAt: at(second),
    kind: "secret_request",
    label: `KEY_${id}`,
    reason: `Reason ${id}`,
    status: "pending",
    ...overrides,
});

function mountPanel(first: PanelRequest[], answerSecret: () => Promise<void> = async () => {}) {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    let requests = first;
    let errors: ReadonlyMap<string, { message: string }> = new Map();
    const render = () =>
        act(() =>
            root.render(
                <div data-sdk-chat-pane="">
                    <SdkRequestPanel
                        requests={requests}
                        respondingIds={new Set()}
                        responseErrors={errors}
                        onRespondApproval={() => {}}
                        onSubmitUserInput={() => {}}
                        onAnswerSecret={answerSecret}
                        onOpenUrl={() => {}}
                    />
                    <textarea aria-label="Prompt input" />
                </div>,
            ),
        );
    render();
    cleanups.push(() => act(() => root.unmount()));

    const panel = () => container.querySelector("[data-testid='sdk-pending-requests-dock']");
    const headers = () =>
        Array.from(container.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")).filter(
            (el) => el.hasAttribute("aria-controls") && !el.hasAttribute("aria-haspopup"),
        );
    const header = (text: string) => {
        const found = headers().find((el) => el.textContent?.includes(text));
        if (!found) throw new Error(`no header ${text}`);
        return found;
    };
    const form = (text: string) => {
        const id = header(text).getAttribute("aria-controls") ?? "";
        const found = document.getElementById(id);
        if (!found) throw new Error(`no form ${text}`);
        return found;
    };
    return {
        container,
        panel,
        headers,
        header,
        form,
        field: (text: string) => {
            const input = form(text).querySelector("input");
            if (!input) throw new Error(`no field ${text}`);
            return input;
        },
        open: () =>
            headers()
                .filter((el) => el.getAttribute("aria-expanded") === "true")
                .filter((el) => el.closest("[inert]") === null)
                .map((el) => el.dataset.requestHeader),
        set(next: PanelRequest[]) {
            requests = next;
            render();
        },
        fail(id: string, message: string) {
            errors = new Map(errors).set(id, { message });
            render();
        },
        wait: (ms: number) =>
            act(() => {
                jest.advanceTimersByTime(ms);
            }),
    };
}

function type(input: HTMLInputElement, value: string) {
    act(() => {
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set?.call(
            input,
            value,
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
    });
}
const click = (el: HTMLElement | null | undefined) => act(() => el?.click());

describe("SdkRequestPanel", () => {
    test("opens the oldest and shows the others as one line", () => {
        const { headers, open } = mountPanel([question("a", 1), approval("b", 2), key("c", 3)]);
        expect(open()).toEqual(["a"]);
        expect(headers().map((el) => el.getAttribute("aria-expanded"))).toEqual([
            "true",
            "false",
            "false",
        ]);
        expect(headers().map((el) => el.textContent)).toEqual([
            "Has a questionQuestion a?",
            "Approval brun b",
            "KEY_cReason c",
        ]);
    });

    // Muted text is `text-xs`, which follows the chat font setting: a fixed size next to it ends up
    // smaller (TSK-86).
    test("all its text follows the chat font size", () => {
        const options = [{ label: "Here", description: "On this Mac" }];
        const { container } = mountPanel([
            { ...question("a", 1), questions: [{ id: "q", question: "Where?", options }] },
            approval("b", 2),
            key("c", 3),
        ]);

        expect(container.textContent).toContain("On this Mac");
        expect(container.innerHTML).not.toMatch(/(text|leading)-\[[\d.]+px\]/);
        const texts = [
            ...container.querySelectorAll(
                "[data-request-header], legend, button[aria-pressed] span span:first-child, input, button[type=submit]",
            ),
        ];
        expect(texts.length).toBeGreaterThan(5);
        const fixed = texts.filter(
            (el) => !/text-\[length:calc\(var\(--text-sm\)/.test(el.className),
        );
        expect(fixed.map((el) => el.outerHTML)).toEqual([]);
        // A size after a line height would drop it.
        expect(container.querySelector("[data-request-header]")?.className).toContain("leading-[");
    });

    test("opening one collapses the other and keeps what was typed", () => {
        const { header, field, form, open } = mountPanel([question("a", 1), key("c", 3)]);
        type(field("Question a?"), "later");
        click(header("KEY_c"));
        expect(open()).toEqual(["c"]);
        expect(form("Question a?").closest("[inert]")).not.toBeNull();
        click(header("Question a?"));
        expect(open()).toEqual(["a"]);
        expect(field("Question a?").value).toBe("later");
        click(header("Question a?"));
        expect(open()).toEqual([]);
    });

    test("a request that arrives leaves the form being filled in alone", () => {
        const { field, set, open } = mountPanel([question("a", 2)]);
        const input = field("Question a?");
        type(input, "typing");
        act(() => input.focus());
        set([key("c", 1), question("a", 2)]);
        expect(open()).toEqual(["a"]);
        expect(field("Question a?")).toBe(input);
        expect(input.value).toBe("typing");
        expect(document.activeElement).toBe(input);
    });

    test("an answered request closes with its content while the next opens", () => {
        const { header, form, set, open, wait, headers } = mountPanel([
            question("a", 1),
            approval("b", 2),
        ]);
        set([approval("b", 2)]);
        expect(open()).toEqual(["b"]);
        expect(header("Question a?").closest("[inert]")).not.toBeNull();
        expect(form("Question a?").textContent).toContain("Yes");
        wait(300);
        expect(headers().map((el) => el.dataset.requestHeader)).toEqual(["b"]);
    });

    test("the panel goes after its last request, and a collapsed one goes the same way", () => {
        const { header, set, panel, wait } = mountPanel([question("a", 1)]);
        click(header("Question a?"));
        set([]);
        wait(299);
        expect(panel()).not.toBeNull();
        wait(1);
        expect(panel()).toBeNull();
    });

    test("a request that comes right back stays, and another opened meanwhile stays open", () => {
        const { set, wait, open, headers } = mountPanel([question("a", 1), approval("b", 2)]);
        set([approval("b", 2)]);
        wait(100);
        set([question("a", 1), approval("b", 2)]);
        wait(1000);
        expect(headers().map((el) => el.dataset.requestHeader)).toEqual(["a", "b"]);
        expect(open()).toEqual(["b"]);
    });

    test("only a request that arrives later moves in", () => {
        const starting = (el: Element | null) =>
            el?.parentElement?.querySelector("[class*='starting:']") ?? null;
        const present = mountPanel([question("a", 1)]);
        expect(starting(present.panel())).toBeNull();
        const empty = mountPanel([]);
        expect(empty.panel()).toBeNull();
        empty.set([question("a", 1)]);
        expect(starting(empty.panel())).not.toBeNull();
    });

    test("a failed answer shows in its own form and keeps the text", () => {
        const { field, form, fail } = mountPanel([question("a", 1), approval("b", 2)]);
        type(field("Question a?"), "typed");
        fail("a", "Not running.");
        expect(form("Has a question").querySelector("[role='alert']")?.textContent).toBe(
            "Not running.",
        );
        expect(field("Has a question").value).toBe("typed");
    });

    test("a failure brings its request back, unless the owner is in another form", () => {
        const { header, field, fail, open } = mountPanel([question("a", 1), question("b", 2)]);
        click(header("Question b?"));
        act(() => field("Question b?").focus());
        fail("a", "Not running.");
        expect(open()).toEqual(["b"]);
        expect(header("Has a question").textContent).toBe("Has a questionNot running.");

        act(() => field("Question b?").blur());
        fail("a", "Still not running.");
        expect(open()).toEqual(["a"]);
    });

    test("a failed key does the same", async () => {
        let reject: (error: Error) => void = () => {};
        const { header, field, form, open } = mountPanel(
            [key("c", 1), question("b", 2)],
            () => new Promise((_, no) => (reject = no)),
        );
        type(field("KEY_c"), "made-up-value");
        await act(async () => {
            form("KEY_c").querySelector("form")?.requestSubmit();
            await Promise.resolve();
        });
        click(header("Question b?"));
        act(() => field("Question b?").focus());
        await act(async () => {
            reject(new Error("Couldn't be saved."));
            await Promise.resolve();
        });
        expect(open()).toEqual(["b"]);
        expect(header("KEY_c").textContent).toBe("KEY_cCouldn't be saved.");
        expect(field("KEY_c").value).toBe("made-up-value");
    });

    test("a failure of a request that is already gone leaves the next one open", () => {
        const { set, fail, open } = mountPanel([question("a", 1), approval("b", 2)]);
        set([approval("b", 2)]);
        fail("a", "Already answered.");
        expect(open()).toEqual(["b"]);
    });

    test("the menu closes when its request goes, and counts as being in the form", () => {
        const { header, form, fail, set, open } = mountPanel([question("a", 1), approval("b", 2)]);
        click(header("Approval b"));
        const more = form("Approval b").querySelector<HTMLButtonElement>(
            "[aria-label='More approval options']",
        );
        act(() => {
            more?.dispatchEvent(new PointerEvent("pointerdown", { button: 0, bubbles: true }));
        });
        const item = document.querySelector<HTMLElement>("[role='menuitem']");
        expect(item).not.toBeNull();
        act(() => item?.focus());
        fail("a", "Not running.");
        expect(open()).toEqual(["b"]);

        set([question("a", 1)]);
        expect(document.querySelector("[role='menuitem']")).toBeNull();
    });

    test("focus goes from an answered request to the next, then to the prompt", () => {
        const { container, field, header, set } = mountPanel([question("a", 1), approval("b", 2)]);
        act(() => field("Question a?").focus());
        set([approval("b", 2)]);
        expect(document.activeElement).toBe(header("Approval b"));
        set([]);
        expect(document.activeElement).toBe(container.querySelector("textarea"));
    });

    test("focus elsewhere stays where it is", () => {
        const { container, field, set } = mountPanel([question("a", 1), approval("b", 2)]);
        const prompt = container.querySelector("textarea");
        act(() => field("Question a?").focus());
        act(() => prompt?.focus());
        set([approval("b", 2)]);
        expect(document.activeElement).toBe(prompt);
        act(() => prompt?.blur());
        set([]);
        expect(document.activeElement).toBe(document.body);
    });

    test("focus stays with a key whose form is replaced", () => {
        const unconfirmed = key("c", 1, { status: "saved", delivery: "unconfirmed" });
        const { form, header, set } = mountPanel([question("a", 0), unconfirmed]);
        click(header("KEY_c"));
        const sendAgain = form("KEY_c").querySelector<HTMLButtonElement>("button[type='submit']");
        act(() => sendAgain?.focus());
        set([question("a", 0), key("c", 1)]);
        expect(document.activeElement).toBe(header("KEY_c"));
    });

    test("a key whose answer may be lost keeps its place with a fresh form", () => {
        const { field, form, headers, set, open } = mountPanel([key("c", 1), question("a", 2)]);
        type(field("KEY_c"), "made-up-value");
        set([key("c", 1, { status: "saved", delivery: "unconfirmed" }), question("a", 2)]);
        expect(headers().map((el) => el.dataset.requestHeader)).toEqual(["c", "a"]);
        expect(open()).toEqual(["c"]);
        expect(form("KEY_c").querySelector("input")).toBeNull();
        expect(form("KEY_c").textContent).toContain("This may not have reached the agent.");
    });
});
