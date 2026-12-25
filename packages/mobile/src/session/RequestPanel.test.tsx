import type { PanelRequest } from "@taskflow/session-ui/core";
import {
    bundledThemes,
    type SdkPendingApprovalRequest,
    type SdkPendingRequest,
    type SdkPendingUserInputRequest,
    type SdkUserInputQuestion,
} from "@taskflow/shared";
import { afterEach, describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";

import { EMPTY_SUBMIT_STATE, type SubmitState } from "../lib/request-submit";
import { sdkState, secretRequest } from "../lib/session-test-fixtures";
import { instantAnimations } from "../lib/test-animated";
import { act, createElement, createRoot } from "../lib/test-react";
import { buildMobileTheme } from "../lib/theme-build";
import type { DropdownOption } from "../ui/dropdown-context";
import type { SessionActions } from "./SessionContexts";
import { sessionUi } from "./session-ui-store";

interface FakeInputProps {
    accessibilityLabel?: string;
    value?: string;
    autoFocus?: boolean;
    onChangeText?: (text: string) => void;
    onFocus?: () => void;
    onBlur?: () => void;
}

const inputs = new Map<string, FakeInputProps>();
let keyboardDismissals = 0;

const Box = (props: { children?: ReactNode }) => createElement("div", null, props.children);

await mock.module("react-native", () => ({
    ...instantAnimations,
    AccessibilityInfo: {
        isReduceMotionEnabled: () => Promise.resolve(false),
        addEventListener: () => ({ remove: () => {} }),
    },
    Alert: { alert: () => {} },
    Keyboard: {
        addListener: () => ({ remove: () => {} }),
        dismiss: () => {
            keyboardDismissals += 1;
        },
    },
    Linking: { openURL: () => Promise.resolve() },
    Pressable: (props: {
        children?: ReactNode | ((state: { pressed: boolean }) => ReactNode);
        onPress?: () => void;
        disabled?: boolean;
        accessibilityLabel?: string;
        accessibilityState?: { expanded?: boolean };
    }) =>
        createElement(
            "button",
            {
                type: "button",
                "aria-label": props.accessibilityLabel,
                "aria-expanded": props.accessibilityState?.expanded,
                disabled: props.disabled,
                onClick: props.onPress,
            },
            typeof props.children === "function"
                ? props.children({ pressed: false })
                : props.children,
        ),
    ScrollView: Box,
    StyleSheet: { create: <T extends Record<string, unknown>>(styles: T): T => styles },
    Text: (props: { children?: ReactNode }) => createElement("span", null, props.children),
    TextInput: (props: FakeInputProps) => {
        inputs.set(props.accessibilityLabel ?? "", props);
        return createElement("input", { value: props.value, readOnly: true });
    },
    View: Box,
}));
await mock.module("react-native-svg", () => ({
    parse: () => ({ tag: "svg", props: {}, children: [] }),
    SvgAst: () => null,
}));
await mock.module("../ui/GlassMenuButton", () => ({
    GlassMenuButton: (props: { options: DropdownOption[]; onSelect: (value: string) => void }) =>
        props.options.map((option) =>
            createElement(
                "button",
                { key: option.value, onClick: () => props.onSelect(option.value) },
                option.label,
            ),
        ),
}));

const { makeSdkSessionKey, useSdkSessionStore } = await import("@taskflow/session-ui/core");
const { ThemeProvider } = await import("../theme/ThemeProvider");
const { RequestSubmitContext, SessionActionsContext } = await import("./SessionContexts");
const { RequestPanel } = await import("./RequestPanel");

const theme = buildMobileTheme(bundledThemes[0].source);
const sessionKey = makeSdkSessionKey("b1", "s1");
const cleanups: (() => void)[] = [];

afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
    inputs.clear();
    keyboardDismissals = 0;
    useSdkSessionStore.setState({ sessions: {} });
    sessionUi.clearAll();
});

const at = (second: number) => `2026-12-24T00:00:0${second}.000Z`;

const question = (
    id: string,
    second: number,
    questions: SdkUserInputQuestion[] = [
        { id: "q", question: `Question ${id}?`, options: [{ label: `Yes ${id}` }] },
    ],
): SdkPendingUserInputRequest => ({
    requestId: id,
    sessionId: "s1",
    turnId: "t1",
    kind: "user_input",
    createdAt: at(second),
    questions,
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
    supportsFeedback: true,
});

function mountPanel(first: PanelRequest[], focusRequestId: string | null = null) {
    const sent: unknown[][] = [];
    const respond =
        (kind: string) =>
        (...args: unknown[]) => {
            sent.push([kind, ...args]);
            return Promise.resolve();
        };
    const actions: SessionActions = {
        sessionKey,
        readOnly: false,
        loadDetail: () => Promise.resolve(),
        respondApproval: respond("approval"),
        respondInput: respond("input"),
        answerSecret: respond("secret"),
        promoteQueuedPrompt: () => Promise.resolve(),
        removeQueuedPrompt: () => Promise.resolve(),
        chatOpener: () => null,
    };
    const container = document.createElement("div");
    const root = createRoot(container);
    cleanups.push(() => act(() => root.unmount()));
    let requests = first;
    let submit: SubmitState = EMPTY_SUBMIT_STATE;
    let covered = false;
    const render = () => {
        const pending = requests.filter(
            (request): request is SdkPendingRequest => request.kind !== "secret_request",
        );
        act(() => {
            useSdkSessionStore.setState({ sessions: { [sessionKey]: sdkState([], pending) } });
            root.render(
                <ThemeProvider theme={theme}>
                    <SessionActionsContext.Provider value={actions}>
                        <RequestSubmitContext.Provider value={{ submit, pending }}>
                            <RequestPanel
                                sessionKey={sessionKey}
                                requests={requests}
                                covered={covered}
                                room={400}
                                focusRequestId={focusRequestId}
                            />
                        </RequestSubmitContext.Provider>
                    </SessionActionsContext.Provider>
                </ThemeProvider>,
            );
        });
    };
    render();
    const button = (name: string) => {
        const found = Array.from(container.querySelectorAll("button")).find(
            (b) =>
                (b.getAttribute("aria-label") ?? b.textContent) === name &&
                !b.closest('[aria-hidden="true"]'),
        );
        if (!found) throw new Error(`no button ${name}`);
        return found;
    };
    const input = (label: string) => {
        const found = inputs.get(label);
        if (!found) throw new Error(`no input ${label}`);
        return found;
    };
    return {
        container,
        sent,
        button,
        input,
        press: (name: string) => act(() => button(name).click()),
        type: (label: string, text: string) => act(() => input(label).onChangeText?.(text)),
        show: (next: PanelRequest[]) => {
            requests = next;
            render();
        },
        fail: (id: string, message: string) => {
            submit = { submitting: [], errors: { [id]: message } };
            render();
        },
        cover: (next: boolean) => {
            covered = next;
            render();
        },
        /** The requests' lines, the open one marked. */
        lines: () =>
            Array.from(container.querySelectorAll("button[aria-expanded]")).map(
                (line) =>
                    `${line.getAttribute("aria-expanded") === "true" ? "> " : ""}${line.getAttribute("aria-label")}`,
            ),
    };
}

describe("RequestPanel", () => {
    test("opens the oldest and shows the others as one line", () => {
        const panel = mountPanel([question("a", 1), approval("b", 2), secretRequest()]);
        const [open, second, third] = panel.lines();
        expect([open, second]).toEqual(["> Has a question", "Approval b, run b"]);
        expect(third).toStartWith("OPENAI_API_KEY, Needed to run");
        panel.button("Submit");
        expect(() => panel.button("Allow once")).toThrow();
    });

    test("opening another keeps what was typed and puts the keyboard away", () => {
        const panel = mountPanel([question("a", 1), approval("b", 2)]);
        const field = "Custom answer for Question a?";
        act(() => panel.input(field).onFocus?.());
        panel.type(field, "maybe");
        panel.press("Approval b, run b");
        expect(keyboardDismissals).toBe(1);
        expect(panel.lines()).toEqual(["Has a question, Question a?", "> Approval b"]);
        panel.press("Approval b");
        expect(panel.lines()).toEqual(["Has a question, Question a?", "Approval b, run b"]);
        panel.press("Has a question, Question a?");
        expect(panel.input(field).value).toBe("maybe");
    });

    test("a request that arrives opens nothing, and the next opens when one is answered", () => {
        const panel = mountPanel([approval("a", 1)]);
        panel.show([approval("a", 1), approval("b", 2)]);
        expect(panel.lines()).toEqual(["> Approval a", "Approval b, run b"]);
        panel.show([approval("b", 2)]);
        expect(panel.lines()).toEqual(["> Approval b"]);
        panel.show([]);
        expect(panel.container.textContent).toBe("");
    });

    test("a failed answer opens its request, unless another one is being typed into", () => {
        const panel = mountPanel([question("a", 1), approval("b", 2)]);
        panel.fail("b", "connection lost");
        expect(panel.lines()).toEqual(["Has a question, Question a?", "> Approval b"]);
        expect(panel.container.textContent).toContain("connection lost");

        panel.press("Has a question, Question a?");
        act(() => panel.input("Custom answer for Question a?").onFocus?.());
        panel.fail("b", "refused");
        expect(panel.lines()).toEqual(["> Has a question", "Approval b, refused"]);
    });

    test("an alert opens its request once", () => {
        const panel = mountPanel([question("a", 1), approval("b", 2)], "b");
        expect(panel.lines()).toEqual(["Has a question, Question a?", "> Approval b"]);
        panel.press("Has a question, Question a?");
        panel.show([question("a", 1), approval("b", 2), approval("c", 3)]);
        expect(panel.lines()[0]).toBe("> Has a question");
    });

    test("an alert's request may arrive later", () => {
        const panel = mountPanel([question("a", 1)], "b");
        expect(panel.lines()).toEqual(["> Has a question"]);
        panel.show([question("a", 1), approval("b", 2)]);
        expect(panel.lines()).toEqual(["Has a question, Question a?", "> Approval b"]);
    });

    test("the keyboard goes when another request opens over the one being typed into", () => {
        const panel = mountPanel([question("a", 1)], "b");
        act(() => panel.input("Custom answer for Question a?").onFocus?.());
        panel.show([question("a", 1), approval("c", 2)]);
        expect(keyboardDismissals).toBe(0);
        panel.show([question("a", 1), approval("b", 2)]);
        expect(panel.lines()[1]).toBe("> Approval b");
        expect(keyboardDismissals).toBe(1);
    });

    test("a kept reason comes back without taking the keyboard", () => {
        const reason = "Reason for denying";
        const first = mountPanel([approval("a", 1)]);
        first.press("Deny with a reason");
        expect(first.input(reason).autoFocus).toBe(true);
        first.type(reason, "use bun");
        cleanups.splice(0).forEach((fn) => fn());
        const second = mountPanel([approval("a", 1)]);
        expect(second.input(reason)).toMatchObject({ value: "use bun", autoFocus: false });
    });

    test("can't be reached while the slash menu is in its place", () => {
        const panel = mountPanel([approval("a", 1)]);
        panel.cover(true);
        expect(() => panel.button("Allow once")).toThrow();
        panel.cover(false);
        panel.press("Allow once");
        expect(panel.sent).toEqual([["approval", "a", "allow_once", undefined]]);
    });

    test("the menu holds the other answers, and a reason goes with Deny", () => {
        const panel = mountPanel([approval("a", 1)]);
        panel.press("Allow for session");
        panel.press("Deny with a reason");
        panel.type("Reason for denying", " use bun ");
        panel.press("Deny");
        expect(panel.sent).toEqual([
            ["approval", "a", "allow_session", undefined],
            ["approval", "a", "deny", "use bun"],
        ]);
    });

    test("cancelling a reason drops it", () => {
        const panel = mountPanel([approval("a", 1)]);
        panel.press("Deny with a reason");
        panel.type("Reason for denying", "no");
        panel.press("Cancel");
        panel.press("Deny");
        expect(panel.sent).toEqual([["approval", "a", "deny", undefined]]);
    });

    test("several questions go out together, once all are answered", () => {
        const panel = mountPanel([
            question("a", 1, [
                {
                    id: "checks",
                    question: "Which checks?",
                    multiSelect: true,
                    options: [{ label: "Tests" }, { label: "Lint" }],
                },
                { id: "branch", question: "Which branch?", options: [{ label: "main" }] },
            ]),
        ]);
        panel.press("Tests");
        panel.press("Lint");
        expect(panel.button("Submit").disabled).toBe(true);
        panel.press("main");
        // An own answer replaces the one that was picked.
        panel.type("Custom answer for Which branch?", "hotfix");
        panel.press("Submit");
        expect(panel.sent).toEqual([
            ["input", "a", { checks: ["Tests", "Lint"], branch: "hotfix" }],
        ]);
    });
});
