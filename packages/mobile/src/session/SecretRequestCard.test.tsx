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
const scrolls: [string, number][] = [];
const layouts: ((event: { nativeEvent: { layout: { y: number } } }) => void)[] = [];
const keyboard = { visible: false, shown: new Set<() => void>() };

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
    Keyboard: {
        isVisible: () => keyboard.visible,
        addListener: (name: string, listener: () => void) => {
            if (name === "keyboardDidShow") keyboard.shown.add(listener);
            return { remove: () => keyboard.shown.delete(listener) };
        },
    },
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
    View: (props: { children?: ReactNode; onLayout?: (typeof layouts)[number] }) => {
        if (props.onLayout) layouts.push(props.onLayout);
        return createElement("div", null, props.children);
    },
}));
await mock.module("react-native-svg", () => ({
    parse: () => ({ tag: "svg", props: {}, children: [] }),
    SvgAst: () => null,
}));

const { secretCardKey } = await import("@taskflow/session-ui/core");
const { ThemeProvider } = await import("../theme/ThemeProvider");
const { SessionActionsContext } = await import("./SessionContexts");
const { SecretRequestCard } = await import("./SecretRequestCard");

const theme = buildMobileTheme(bundledThemes[0].source);
const cleanups: (() => void)[] = [];

afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
    inputs.clear();
    focused.length = 0;
    opened.length = 0;
    alerts.length = 0;
    scrolls.length = 0;
    layouts.length = 0;
    keyboard.visible = false;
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
        scrollToRequest: (requestId, offsetY) => scrolls.push([requestId, offsetY]),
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
                            <SecretRequestCard key={secretCardKey(item)} request={item} />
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

describe("SecretRequestCard", () => {
    test("sends exactly what was typed, once", async () => {
        let finish = () => {};
        const card = mount(secretRequest(), () => new Promise((resolve) => (finish = resolve)));
        expect(card.button("Save").disabled).toBe(true);
        card.type(" made up ");
        const save = card.button("Save");
        await act(async () => {
            save.click();
            save.click();
            await Promise.resolve();
        });
        expect(card.replies).toEqual([
            { requestId: "secret-1", reply: { type: "save", values: { value: " made up " } } },
        ]);
        // iOS can offer to save a masked field that goes away with text in it.
        expect(card.input().value).toBe("");
        expect(card.input().editable).toBe(false);
        await act(async () => {
            finish();
            await Promise.resolve();
        });
        expect(card.input().value).toBe("");
        expect(card.replies).toHaveLength(1);
    });

    test("a failed save keeps what was typed and says why", async () => {
        const card = mount(secretRequest(), () => Promise.reject(new Error("connection lost")));
        card.type("made-up");
        await card.press("Save");
        expect(card.input().value).toBe("made-up");
        expect(card.container.textContent).toContain("connection lost");
        expect(card.button("Save").disabled).toBe(false);
    });

    test("a save that fails while the row is away is told when it is back", async () => {
        let fail = (_error: Error) => {};
        const request = secretRequest();
        const card = mount(request, () => new Promise((_, reject) => (fail = reject)));
        card.type("made-up");
        await card.press("Save");
        card.show(null);
        await act(async () => {
            fail(new Error("connection lost"));
            await Promise.resolve();
        });
        card.show(request);
        expect(card.input().value).toBe("made-up");
        expect(card.container.textContent).toContain("connection lost");
    });

    test("a row that scrolls away and comes back keeps the text, but masked", async () => {
        const request = secretRequest();
        const card = mount(request);
        card.type("made-up");
        await card.press("Show OPENAI_API_KEY");
        expect(card.input().secureTextEntry).toBe(false);
        card.show(null);
        card.show(request);
        expect(card.input().value).toBe("made-up");
        expect(card.input().secureTextEntry).toBe(true);
    });

    test("fields: plain ones are shown, optional ones may stay empty", async () => {
        const card = mount(secretRequest({ label: "Mail login", fields: FIELDS }));
        expect(card.input("Email").secureTextEntry).toBe(false);
        expect(card.input("Password").secureTextEntry).toBe(true);
        card.type("a@example.com", "Email");
        expect(card.button("Save").disabled).toBe(true);
        card.type("made-up", "Password");
        await card.press("Save");
        expect(card.replies[0]?.reply).toEqual({
            type: "save",
            values: { email: "a@example.com", password: "made-up" },
        });
    });

    test("return goes to the next field, and from the last one saves", async () => {
        const card = mount(secretRequest({ label: "Mail login", fields: FIELDS.slice(0, 2) }));
        card.type("a@example.com", "Email");
        act(() => card.input("Email").onSubmitEditing?.());
        expect(focused).toEqual(["Password"]);
        expect(card.replies).toEqual([]);
        act(() => card.input("Password").onSubmitEditing?.());
        expect(card.replies).toEqual([]);
        card.type("made-up", "Password");
        await act(async () => {
            card.input("Password").onSubmitEditing?.();
            await Promise.resolve();
        });
        expect(card.replies).toHaveLength(1);
    });

    test("the field being typed in stays above the keyboard and below the header", () => {
        const card = mount(secretRequest({ label: "Mail login", fields: FIELDS }));
        layouts.forEach((layout, index) =>
            layout({ nativeEvent: { layout: { y: 100 * (index + 1) } } }),
        );
        act(() => card.input("Email").onFocus?.());
        // The list still has its full height until the keyboard is there.
        expect(scrolls).toEqual([]);
        keyboard.visible = true;
        act(() => keyboard.shown.forEach((listener) => listener()));
        expect(scrolls).toEqual([["secret-1", 100]]);
        // The keyboard stays when Return moves on.
        act(() => {
            card.input("Password").onFocus?.();
            card.input("Email").onBlur?.();
        });
        expect(scrolls.slice(1)).toEqual([["secret-1", 200]]);
        act(() => card.input("Password").onBlur?.());
        expect(keyboard.shown.size).toBe(0);
    });

    test("keeps the keyboard's helpers and the password manager out", () => {
        const card = mount();
        expect(card.input()).toMatchObject({
            autoCapitalize: "none",
            autoCorrect: false,
            autoComplete: "off",
            textContentType: "oneTimeCode",
        });
    });

    test("Decline sends no value", async () => {
        const card = mount();
        card.type("made-up");
        await card.press("Decline");
        expect(card.replies).toEqual([{ requestId: "secret-1", reply: { type: "decline" } }]);
    });

    test("the link shows its host and opens in the browser", () => {
        const card = mount();
        const link = card.container.querySelector<HTMLElement>('[role="link"]');
        expect(link?.textContent).toContain("platform.openai.com");
        act(() => link?.click());
        expect(opened).toEqual(["https://platform.openai.com/api-keys"]);
    });

    test("says where the value goes", async () => {
        const card = mount();
        await card.press("Agent access for 24h");
        expect(alerts[0]).toContain("private file");
    });

    test("an answer that may not have arrived has no fields, only Dismiss and Send again", async () => {
        const card = mount(secretRequest({ status: "saved", delivery: "unconfirmed" }));
        expect(inputs.size).toBe(0);
        expect(card.container.textContent).toContain("This may not have reached the agent.");
        expect(card.container.textContent).toContain("Your answer");
        expect(card.container.textContent).not.toContain("Needs a key");
        await card.press("Send again");
        await card.press("Dismiss");
        expect(card.replies.map(({ reply }) => reply)).toEqual([
            { type: "resend" },
            { type: "dismiss" },
        ]);
    });
});
