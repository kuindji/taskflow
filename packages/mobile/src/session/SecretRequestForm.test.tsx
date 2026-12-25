import { afterEach, describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import {
    bundledThemes,
    type SdkSecretRequestItem,
    type SecretRequestField,
    type SecretRequestReply,
} from "@taskflow/shared";

import { act, createElement, createRoot } from "../lib/test-react";
import { secretRequest } from "../lib/session-test-fixtures";
import { buildMobileTheme } from "../lib/theme-build";
import type { SessionActions } from "./SessionContexts";
import { sessionUi } from "./session-ui-store";

interface FakeInputProps {
    accessibilityLabel?: string;
    value?: string;
    secureTextEntry?: boolean;
    editable?: boolean;
    autoCapitalize?: string;
    autoCorrect?: boolean;
    autoComplete?: string;
    textContentType?: string;
    onChangeText?: (text: string) => void;
    onSubmitEditing?: () => void;
    onFocus?: () => void;
    onBlur?: () => void;
    ref?: (handle: { focus: () => void } | null) => void;
}

const inputs = new Map<string, FakeInputProps>();
const focused: string[] = [];
const opened: string[] = [];
const alerts: string[] = [];

function FakeTextInput(props: FakeInputProps) {
    const label = props.accessibilityLabel ?? "";
    inputs.set(label, props);
    props.ref?.({ focus: () => focused.push(label) });
    return createElement("input", { "aria-label": label, value: props.value, readOnly: true });
}

function FakePressable(props: {
    children?: ReactNode | ((state: { pressed: boolean }) => ReactNode);
    onPress?: () => void;
    disabled?: boolean;
    accessibilityLabel?: string;
}) {
    return createElement(
        "button",
        {
            type: "button",
            "aria-label": props.accessibilityLabel,
            disabled: props.disabled,
            onClick: props.onPress,
        },
        typeof props.children === "function" ? props.children({ pressed: false }) : props.children,
    );
}

await mock.module("react-native", () => ({
    Alert: { alert: (title: string, text: string) => alerts.push(`${title}: ${text}`) },
    Keyboard: { addListener: () => ({ remove: () => {} }) },
    Linking: {
        openURL: (url: string) => {
            opened.push(url);
            return Promise.resolve();
        },
    },
    Pressable: FakePressable,
    StyleSheet: { create: <T extends Record<string, unknown>>(styles: T): T => styles },
    Text: (props: { children?: ReactNode; onPress?: () => void; accessibilityRole?: string }) =>
        createElement(
            "span",
            { role: props.accessibilityRole, onClick: props.onPress },
            props.children,
        ),
    TextInput: FakeTextInput,
    ScrollView: (props: { children?: ReactNode }) => createElement("div", null, props.children),
    View: (props: { children?: ReactNode }) => createElement("div", null, props.children),
}));
await mock.module("react-native-svg", () => ({
    parse: () => ({ tag: "svg", props: {}, children: [] }),
    SvgAst: () => null,
}));

const { secretCardKey } = await import("@taskflow/session-ui/core");
const { ThemeProvider } = await import("../theme/ThemeProvider");
const { SessionActionsContext } = await import("./SessionContexts");
const { SecretRequestForm } = await import("./SecretRequestForm");

const theme = buildMobileTheme(bundledThemes[0].source);
const cleanups: (() => void)[] = [];

afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
    inputs.clear();
    focused.length = 0;
    opened.length = 0;
    alerts.length = 0;
    sessionUi.clearAll();
});

const FIELDS: SecretRequestField[] = [
    { name: "email", label: "Email", secret: false },
    { name: "password", label: "Password" },
    { name: "note", label: "Note", optional: true },
];

function mount(
    request: SdkSecretRequestItem = secretRequest(),
    answer: () => Promise<void> = () => Promise.resolve(),
) {
    const replies: { requestId: string; reply: SecretRequestReply }[] = [];
    const actions: SessionActions = {
        sessionKey: "b:s1",
        readOnly: false,
        loadDetail: () => Promise.resolve(),
        respondApproval: () => Promise.resolve(),
        respondInput: () => Promise.resolve(),
        answerSecret: (requestId, reply) => {
            replies.push({ requestId, reply });
            return answer();
        },
        promoteQueuedPrompt: () => Promise.resolve(),
        removeQueuedPrompt: () => Promise.resolve(),
        chatOpener: () => null,
    };
    const container = document.createElement("div");
    const root = createRoot(container);
    cleanups.push(() => act(() => root.unmount()));
    const show = (item: SdkSecretRequestItem | null) =>
        act(() => {
            root.render(
                <ThemeProvider theme={theme}>
                    <SessionActionsContext.Provider value={actions}>
                        {item ? (
                            <SecretRequestForm key={secretCardKey(item)} request={item} />
                        ) : null}
                    </SessionActionsContext.Provider>
                </ThemeProvider>,
            );
        });
    show(request);
    const button = (name: string) => {
        const found = Array.from(container.querySelectorAll("button")).find(
            (b) => (b.getAttribute("aria-label") ?? b.textContent) === name,
        );
        if (!found) throw new Error(`no button ${name}`);
        return found;
    };
    const input = (label = request.label) => {
        const found = inputs.get(label);
        if (!found) throw new Error(`no input ${label}`);
        return found;
    };
    return {
        container,
        replies,
        show,
        button,
        input,
        type: (text: string, label?: string) => act(() => input(label).onChangeText?.(text)),
        press: (name: string) =>
            act(async () => {
                button(name).click();
                await Promise.resolve();
            }),
    };
}

describe("SecretRequestForm", () => {
    test("sends exactly what was typed, once", async () => {
        let finish = () => {};
        const form = mount(secretRequest(), () => new Promise((resolve) => (finish = resolve)));
        expect(form.button("Save").disabled).toBe(true);
        form.type(" made up ");
        const save = form.button("Save");
        await act(async () => {
            save.click();
            save.click();
            await Promise.resolve();
        });
        expect(form.replies).toEqual([
            { requestId: "secret-1", reply: { type: "save", values: { value: " made up " } } },
        ]);
        // iOS can offer to save a masked field that goes away with text in it.
        expect(form.input().value).toBe("");
        expect(form.input().editable).toBe(false);
        await act(async () => {
            finish();
            await Promise.resolve();
        });
        expect(form.input().value).toBe("");
        expect(form.replies).toHaveLength(1);
    });

    test("a failed save keeps what was typed and says why", async () => {
        const form = mount(secretRequest(), () => Promise.reject(new Error("connection lost")));
        form.type("made-up");
        await form.press("Save");
        expect(form.input().value).toBe("made-up");
        expect(form.container.textContent).toContain("connection lost");
        expect(form.button("Save").disabled).toBe(false);
    });

    test("a save that fails while the form is away is told when it is back", async () => {
        let fail = (_error: Error) => {};
        const request = secretRequest();
        const form = mount(request, () => new Promise((_, reject) => (fail = reject)));
        form.type("made-up");
        await form.press("Save");
        form.show(null);
        await act(async () => {
            fail(new Error("connection lost"));
            await Promise.resolve();
        });
        form.show(request);
        expect(form.input().value).toBe("made-up");
        expect(form.container.textContent).toContain("connection lost");
    });

    test("a form that goes away and comes back keeps the text, but masked", async () => {
        const request = secretRequest();
        const form = mount(request);
        form.type("made-up");
        await form.press("Show OPENAI_API_KEY");
        expect(form.input().secureTextEntry).toBe(false);
        form.show(null);
        form.show(request);
        expect(form.input().value).toBe("made-up");
        expect(form.input().secureTextEntry).toBe(true);
    });

    test("fields: plain ones are shown, optional ones may stay empty", async () => {
        const form = mount(secretRequest({ label: "Mail login", fields: FIELDS }));
        expect(form.input("Email").secureTextEntry).toBe(false);
        expect(form.input("Password").secureTextEntry).toBe(true);
        form.type("a@example.com", "Email");
        expect(form.button("Save").disabled).toBe(true);
        form.type("made-up", "Password");
        await form.press("Save");
        expect(form.replies[0]?.reply).toEqual({
            type: "save",
            values: { email: "a@example.com", password: "made-up" },
        });
    });

    test("return goes to the next field, and from the last one saves", async () => {
        const form = mount(secretRequest({ label: "Mail login", fields: FIELDS.slice(0, 2) }));
        form.type("a@example.com", "Email");
        act(() => form.input("Email").onSubmitEditing?.());
        expect(focused).toEqual(["Password"]);
        expect(form.replies).toEqual([]);
        act(() => form.input("Password").onSubmitEditing?.());
        expect(form.replies).toEqual([]);
        form.type("made-up", "Password");
        await act(async () => {
            form.input("Password").onSubmitEditing?.();
            await Promise.resolve();
        });
        expect(form.replies).toHaveLength(1);
    });

    test("keeps the keyboard's helpers and the password manager out", () => {
        const form = mount();
        expect(form.input()).toMatchObject({
            autoCapitalize: "none",
            autoCorrect: false,
            autoComplete: "off",
            textContentType: "oneTimeCode",
        });
    });

    test("Decline sends no value", async () => {
        const form = mount();
        form.type("made-up");
        await form.press("Decline");
        expect(form.replies).toEqual([{ requestId: "secret-1", reply: { type: "decline" } }]);
    });

    test("the link shows its host and opens in the browser", () => {
        const form = mount();
        const link = form.container.querySelector<HTMLElement>('[role="link"]');
        expect(link?.textContent).toContain("platform.openai.com");
        act(() => link?.click());
        expect(opened).toEqual(["https://platform.openai.com/api-keys"]);
    });

    test("says where the value goes", async () => {
        const form = mount();
        await form.press("Agent access for 24h");
        expect(alerts[0]).toContain("private file");
    });

    test("an answer that may not have arrived has no fields, only Dismiss and Send again", async () => {
        const form = mount(secretRequest({ status: "saved", delivery: "unconfirmed" }));
        expect(inputs.size).toBe(0);
        expect(form.container.textContent).toContain("This may not have reached the agent.");
        await form.press("Send again");
        await form.press("Dismiss");
        expect(form.replies.map(({ reply }) => reply)).toEqual([
            { type: "resend" },
            { type: "dismiss" },
        ]);
    });
});
