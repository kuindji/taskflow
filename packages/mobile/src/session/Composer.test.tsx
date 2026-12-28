import { afterEach, describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import {
    makeSdkSessionKey,
    useSdkSessionStore,
    type SdkTransport,
} from "@taskflow/session-ui/core";
import {
    bundledThemes,
    MSG,
    RequestRefusedError,
    type SdkCommand,
    type SdkUserMessageItem,
} from "@taskflow/shared";

import type { ConnectionContextValue } from "../connection/useConnection";
import { act, createElement, createRoot } from "../lib/test-react";
import { instantAnimations } from "../lib/test-animated";
import { sdkState } from "../lib/session-test-fixtures";
import { buildMobileTheme } from "../lib/theme-build";
import { sessionUi } from "./session-ui-store";

interface Selection {
    start: number;
    end: number;
}
type SelectionHandler = (event: { nativeEvent: { selection: Selection } }) => void;
type ChangeHandler = (event: { nativeEvent: { text: string; selection?: Selection } }) => void;

interface CapturedInput {
    id: number;
    value?: string;
    style?: unknown;
    autoFocus?: boolean;
    onChange?: ChangeHandler;
    onSelectionChange?: SelectionHandler;
    onFocus?: () => void;
    onBlur?: () => void;
    clearCalls: number;
    focused: boolean;
}

let nextInputId = 0;
const mountedInputs: CapturedInput[] = [];
let nextFocused = false;
const setSelectionCalls: [number, number][] = [];
const keyboardListeners = new Map<string, (event?: unknown) => void>();
let keyboardDismissals = 0;

function FakeTextInput(props: {
    value?: string;
    style?: unknown;
    autoFocus?: boolean;
    onChange?: ChangeHandler;
    onSelectionChange?: SelectionHandler;
    onFocus?: () => void;
    onBlur?: () => void;
    ref?: { current: unknown } | ((instance: unknown) => void);
}) {
    const id = ++nextInputId;
    const entry: CapturedInput = {
        id,
        value: props.value,
        style: props.style,
        autoFocus: props.autoFocus,
        onChange: props.onChange,
        onSelectionChange: props.onSelectionChange,
        onFocus: props.onFocus,
        onBlur: props.onBlur,
        clearCalls: 0,
        focused: nextFocused,
    };
    const handle = {
        clear: () => {
            entry.clearCalls += 1;
        },
        isFocused: () => entry.focused,
        focus: () => {
            entry.focused = true;
            nextFocused = true;
        },
        setSelection: (start: number, end: number) => {
            setSelectionCalls.push([start, end]);
        },
    };
    if (typeof props.ref === "function") props.ref(handle);
    else if (props.ref) props.ref.current = handle;

    const existingIndex = mountedInputs.findIndex((item) => item.id === id);
    if (existingIndex === -1) mountedInputs.push(entry);
    else mountedInputs[existingIndex] = entry;

    return createElement("textarea", {
        "data-input-id": String(id),
        value: props.value ?? "",
        readOnly: true,
    });
}

await mock.module("react-native", () => ({
    ...instantAnimations,
    AccessibilityInfo: {
        isReduceMotionEnabled: () => Promise.resolve(false),
        isReduceTransparencyEnabled: () => Promise.resolve(false),
        addEventListener: () => ({ remove: () => {} }),
    },
    Keyboard: {
        addListener: (name: string, listener: (event?: unknown) => void) => {
            keyboardListeners.set(name, listener);
            return { remove: () => keyboardListeners.delete(name) };
        },
        dismiss: () => {
            keyboardDismissals += 1;
        },
    },
    Alert: { alert: () => {} },
    Dimensions: { get: () => ({ width: 834, height: 1210 }) },
    Linking: { openURL: () => Promise.resolve() },
    useWindowDimensions: () => ({ width: 834, height: 1210 }),
    Platform: { OS: "ios", Version: "18.4", isPad: true },
    Pressable: (props: {
        children?: ReactNode | ((state: { pressed: boolean }) => ReactNode);
        onPress?: () => void;
        disabled?: boolean;
        accessibilityLabel?: string;
        accessibilityHint?: string;
    }) =>
        createElement(
            "button",
            {
                type: "button",
                "aria-label": props.accessibilityLabel,
                "aria-description": props.accessibilityHint,
                disabled: props.disabled,
                onClick: props.disabled ? undefined : props.onPress,
            },
            typeof props.children === "function"
                ? props.children({ pressed: false })
                : props.children,
        ),
    FlatList: (props: {
        data: string[];
        renderItem: (row: { item: string; index: number }) => ReactNode;
    }) =>
        createElement(
            "div",
            { "data-list": "" },
            ...props.data.map((item, index) => props.renderItem({ item, index })),
        ),
    ScrollView: (props: { children?: ReactNode }) => createElement("div", null, props.children),
    StyleSheet: {
        create: <T extends Record<string, unknown>>(styles: T): T => styles,
        hairlineWidth: 1,
    },
    Text: (props: { children?: ReactNode }) => createElement("span", null, props.children),
    TextInput: FakeTextInput,
    View: (props: { children?: ReactNode }) => createElement("div", null, props.children),
}));

await mock.module("react-native-safe-area-context", () => ({
    useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

await mock.module("react-native-svg", () => ({
    parse: () => ({ tag: "svg", props: {}, children: [] }),
    SvgAst: () => createElement("svg", null),
}));

await mock.module("expo-image-picker", () => ({
    launchImageLibraryAsync: () => Promise.resolve({ canceled: true }),
}));

await mock.module("expo-glass-effect", () => ({
    GlassView: (props: { children?: ReactNode }) => createElement("div", null, props.children),
    isGlassEffectAPIAvailable: () => false,
    isLiquidGlassAvailable: () => false,
}));

await mock.module("../native/composer-image-deps", () => ({
    composerImageDeps: {},
}));

await mock.module("../native/local-file-holds-store", () => ({
    localFileHolds: () => ({ discard: () => {} }),
}));

await mock.module("./attachment-drafts-store", () => ({
    attachmentDrafts: { forSession: () => null },
}));

await mock.module("./media/ComposerAttachments", () => ({
    ComposerAttachments: () => null,
}));

const { ConnectionContext } = await import("../connection/useConnection");
const { ThemeProvider } = await import("../theme/ThemeProvider");
const { Composer } = await import("./Composer");

const mockConnection = { backendId: "b1", media: null } as unknown as ConnectionContextValue;

const theme = buildMobileTheme(bundledThemes[0].source);
const cleanups: (() => void)[] = [];

afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
    mountedInputs.length = 0;
    nextInputId = 0;
    nextFocused = false;
    setSelectionCalls.length = 0;
    useSdkSessionStore.setState({
        sessions: {},
        commandsBySession: {},
        draftsBySession: {},
        draftRevisionsBySession: {},
        submittedBySession: {},
    });
    sessionUi.clearAll();
});

function mountComposer(transport: SdkTransport, sessionId = "s1") {
    const sessionKey = makeSdkSessionKey("b1", sessionId);
    const container = document.createElement("div");
    const root = createRoot(container);
    const show = (id: string) => {
        act(() => {
            root.render(
                <ConnectionContext.Provider value={mockConnection}>
                    <ThemeProvider theme={theme}>
                        <Composer
                            sessionKey={makeSdkSessionKey("b1", id)}
                            sessionId={id}
                            transport={transport}
                            focusRequestId={null}
                            topInset={0}
                        />
                    </ThemeProvider>
                </ConnectionContext.Provider>,
            );
        });
    };
    show(sessionId);
    cleanups.push(() => act(() => root.unmount()));
    return { container, sessionKey, show };
}

describe("Composer", () => {
    const said = (id: string, text: string): SdkUserMessageItem => ({
        id,
        turnId: "t1",
        createdAt: "2026-12-28T08:00:00.000Z",
        kind: "user_message",
        text,
    });
    const quiet: SdkTransport = {
        sendRequest: async <TRes,>() => ({}) as TRes,
        subscribeEvents: () => () => {},
    };
    const listed = (container: HTMLElement) =>
        Array.from(
            container.querySelectorAll("[data-list] button"),
            (row) => row.getAttribute("aria-label") ?? "",
        );
    const hasButton = (container: HTMLElement, label: string) =>
        container.querySelector(`button[aria-label="${label}"]`) !== null;

    test("a new chat offers openings only when asked, and picking one sends nothing", async () => {
        const calls: string[] = [];
        const { container, sessionKey } = mountComposer({
            sendRequest: async <TRes,>(name: string) => {
                calls.push(name);
                return { starters: ["Review this"] } as TRes;
            },
            subscribeEvents: () => () => {},
        });
        await act(async () => {
            useSdkSessionStore.setState({ sessions: { [sessionKey]: sdkState() } });
        });
        expect(listed(container)).toEqual([]);
        await press(container, "Previous messages");
        expect(listed(container)).toEqual(["Review this"]);
        expect(mountedInputs.at(-1)?.value).toBe("");
        await press(container, "Review this");
        expect(mountedInputs.at(-1)?.value).toBe("Review this");
        expect(mountedInputs.at(-1)?.focused).toBe(false);
        expect(listed(container)).toEqual([]);
        expect(hasButton(container, "Send")).toBe(true);
        expect(calls).toEqual([MSG.SDK_SESSION_STARTERS]);
    });

    test("a started chat offers its own messages; the button or typing closes the list", async () => {
        const { container, sessionKey } = mountComposer(quiet);
        const items = [said("1", "Go ahead"), said("2", "Commit it"), said("3", "Go ahead")];
        act(() => useSdkSessionStore.setState({ sessions: { [sessionKey]: sdkState(items) } }));
        await press(container, "Previous messages");
        expect(listed(container)).toEqual(["Go ahead", "Commit it"]);
        await press(container, "Close previous messages");
        expect(listed(container)).toEqual([]);
        await press(container, "Previous messages");
        await type("N");
        expect(listed(container)).toEqual([]);
        await type("");
        expect(listed(container)).toEqual([]);
        expect(hasButton(container, "Previous messages")).toBe(true);
    });

    test("a picked command keeps the / menu closed, with the caret at its end", async () => {
        nextFocused = true;
        const { transport, commandRequests } = commandTransport({ s1: COMMANDS });
        const { container, sessionKey } = mountComposer(transport);
        act(() =>
            useSdkSessionStore.setState({
                sessions: { [sessionKey]: sdkState([said("1", "/compact")]) },
            }),
        );
        focusInput();
        await press(container, "Previous messages");
        await press(container, "/compact");
        expect(mountedInputs.at(-1)?.value).toBe("/compact");
        expect(setSelectionCalls.at(-1)).toEqual([8, 8]);
        expect(rowLabels(container)).toEqual([]);
        expect(commandRequests()).toEqual([]);
    });

    test("an open list stays with its chat and is closed on the way back", async () => {
        const { container, show } = mountComposer(quiet);
        act(() =>
            useSdkSessionStore.setState({
                sessions: {
                    [makeSdkSessionKey("b1", "s1")]: sdkState([said("1", "First chat")]),
                    [makeSdkSessionKey("b1", "s2")]: sdkState([said("1", "Second chat")]),
                },
            }),
        );
        await press(container, "Previous messages");
        show("s2");
        await settle();
        expect(listed(container)).toEqual([]);
        show("s1");
        await settle();
        expect(listed(container)).toEqual([]);
    });

    test("a paused queue keeps its button; with nothing to offer Send stays disabled", async () => {
        const { container, sessionKey } = mountComposer(quiet);
        act(() =>
            useSdkSessionStore.setState({
                sessions: {
                    [sessionKey]: sdkState([said("1", "Go ahead")], [], {
                        queueHeld: true,
                        queuedPrompts: [
                            {
                                id: "q1",
                                revision: 1,
                                text: "Next",
                                createdAt: "2026-12-28T08:01:00.000Z",
                            },
                        ],
                    }),
                },
            }),
        );
        expect(hasButton(container, "Resume queue")).toBe(true);
        expect(hasButton(container, "Previous messages")).toBe(false);
        act(() => useSdkSessionStore.setState({ sessions: { [sessionKey]: sdkState() } }));
        await settle();
        expect(hasButton(container, "Previous messages")).toBe(false);
        expect(
            container.querySelector<HTMLButtonElement>('button[aria-label="Send"]')?.disabled,
        ).toBe(true);
    });

    test("clears draft, resets native TextInput, preserves focus, and drops stale onChangeText after send", async () => {
        const sent: unknown[] = [];
        const transport: SdkTransport = {
            sendRequest: async <TRes,>(_type: string, payload: unknown) => {
                sent.push(payload);
                return {} as TRes;
            },
            subscribeEvents: () => () => {},
        };

        nextFocused = true;
        const { container, sessionKey } = mountComposer(transport);
        const beforeSendInput = mountedInputs.at(-1);
        expect(beforeSendInput).toBeDefined();

        act(() => {
            beforeSendInput?.onChange?.({ nativeEvent: { text: "Hello agent" } });
        });
        expect(useSdkSessionStore.getState().draftsBySession[sessionKey]).toBe("Hello agent");

        const sendButton = container.querySelector('button[aria-label="Send"]');
        expect(sendButton).not.toBeNull();
        const staleOnChange = mountedInputs.at(-1)?.onChange;

        await act(async () => {
            sendButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({ sessionId: "s1", text: "Hello agent" });
        expect(typeof (sent[0] as { clientMessageId?: unknown } | undefined)?.clientMessageId).toBe(
            "string",
        );
        expect(useSdkSessionStore.getState().draftsBySession[sessionKey]).toBeUndefined();

        const afterSendInput = mountedInputs.at(-1);
        expect(afterSendInput?.value).toBe("");
        expect(afterSendInput?.autoFocus).toBe(true);
        expect(mountedInputs.some((entry) => entry.clearCalls > 0)).toBe(true);

        // A queued native onChange from the pre-clear TextInput must not restore the sent text.
        act(() => {
            staleOnChange?.({ nativeEvent: { text: "Hello agent" } });
        });
        expect(useSdkSessionStore.getState().draftsBySession[sessionKey]).toBeUndefined();
    });

    test("offers Hide keyboard on iPad only while the keyboard is up", () => {
        const transport: SdkTransport = {
            sendRequest: async <TRes,>() => ({}) as TRes,
            subscribeEvents: () => () => {},
        };
        const { container } = mountComposer(transport);
        const hideButton = () =>
            Array.from(container.querySelectorAll("button")).find((button) =>
                button.textContent?.includes("Hide keyboard"),
            );
        expect(hideButton()).toBeUndefined();

        const show = (screenY: number) =>
            act(() => keyboardListeners.get("keyboardWillShow")?.({ endCoordinates: { screenY } }));
        show(870);
        const button = hideButton();
        expect(button).toBeDefined();
        const before = keyboardDismissals;
        act(() => button?.click());
        expect(keyboardDismissals).toBe(before + 1);

        act(() => keyboardListeners.get("keyboardWillHide")?.());
        expect(hideButton()).toBeUndefined();

        // The system hide key ends with a frame below the window.
        show(870);
        expect(hideButton()).toBeDefined();
        show(1210);
        expect(hideButton()).toBeUndefined();
    });

    test("preserves draft when sendPrompt rejects", async () => {
        const transport: SdkTransport = {
            sendRequest: async () => {
                throw new Error("offline");
            },
            subscribeEvents: () => () => {},
        };

        const { container, sessionKey } = mountComposer(transport);
        act(() => {
            mountedInputs.at(-1)?.onChange?.({ nativeEvent: { text: "Keep me" } });
        });

        const sendButton = container.querySelector('button[aria-label="Send"]');
        await act(async () => {
            sendButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(useSdkSessionStore.getState().draftsBySession[sessionKey]).toBe("Keep me");
        expect(mountedInputs.at(-1)?.value).toBe("Keep me");
        expect(mountedInputs.every((entry) => entry.clearCalls === 0)).toBe(true);
    });
});

const COMMANDS: SdkCommand[] = [
    { name: "context", description: "Show current context usage", kind: "command" },
    {
        name: "compact",
        description: "Summarize the conversation",
        argumentHint: "<instructions>",
        kind: "command",
    },
    { name: "unslop", description: "Cut AI tells from any writing", kind: "skill" },
];

/** Answers command requests from `lists` (per session) and accepts everything else. */
function commandTransport(lists: Record<string, SdkCommand[] | Promise<SdkCommand[]>>) {
    const requests: { type: string; sessionId: string }[] = [];
    const transport: SdkTransport = {
        sendRequest: async <TRes,>(type: string, payload: unknown) => {
            const { sessionId } = payload as { sessionId: string };
            requests.push({ type, sessionId });
            if (type !== MSG.SDK_SESSION_COMMANDS) return {} as TRes;
            const commands = await lists[sessionId];
            if (!commands) throw new Error("Unknown request");
            return { commands } as TRes;
        },
        subscribeEvents: () => () => {},
    };
    return {
        transport,
        commandRequests: () => requests.filter(({ type }) => type === MSG.SDK_SESSION_COMMANDS),
        prompts: () => requests.filter(({ type }) => type === MSG.SDK_SESSION_PROMPT),
    };
}

/** Lets a command request answer and the menu draw. */
const settle = () =>
    act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
const focusInput = () => act(() => mountedInputs.at(-1)?.onFocus?.());
const moveCaret = (start: number, end = start) =>
    act(() =>
        mountedInputs.at(-1)?.onSelectionChange?.({ nativeEvent: { selection: { start, end } } }),
    );
/** Like iOS: the change carries the caret; a selection event follows only if its offset moved. */
const type = async (text: string, caret = text.length) => {
    const selection = { start: caret, end: caret };
    act(() => mountedInputs.at(-1)?.onChange?.({ nativeEvent: { text, selection } }));
    await settle();
};
const press = async (container: HTMLElement, label: string) => {
    const button = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    if (!button) throw new Error(`No button labelled ${label}`);
    act(() => button.click());
    await settle();
};
const rowLabels = (container: HTMLElement) =>
    Array.from(container.querySelectorAll("button"))
        .map((button) => button.getAttribute("aria-label") ?? "")
        .filter((label) => label.startsWith("/"));

describe("a slow or lost answer", () => {
    /** Prompts wait for `answers`; the chat is open and in step with the backend. */
    function openChat() {
        const answers: PromiseWithResolvers<unknown>[] = [];
        const transport: SdkTransport = {
            sendRequest: async <TRes,>() => {
                const answer = Promise.withResolvers<unknown>();
                answers.push(answer);
                return (await answer.promise) as TRes;
            },
            subscribeEvents: () => () => {},
        };
        const mounted = mountComposer(transport);
        const showItems = async (...items: SdkUserMessageItem[]) => {
            act(() =>
                useSdkSessionStore.setState({
                    sessions: { [mounted.sessionKey]: sdkState(items) },
                }),
            );
            await settle();
        };
        const draft = () => useSdkSessionStore.getState().draftsBySession[mounted.sessionKey];
        return { ...mounted, answers, showItems, draft };
    }
    const settleWith = async (settleAnswer: () => void) => {
        settleAnswer();
        await settle();
    };
    const said = (id: string, text: string): SdkUserMessageItem => ({
        id,
        turnId: "t1",
        kind: "user_message",
        text,
        createdAt: "2026-12-24T00:00:00Z",
    });

    test("a message that arrived leaves the draft once the chat shows it", async () => {
        const { container, answers, showItems, draft } = openChat();
        const before = said("u1", "deploy it");
        await showItems(before);
        await type("deploy it");
        await press(container, "Send");
        await settleWith(() => answers[0]?.reject(new Error("connection lost")));
        // The same words from before don't count.
        expect(draft()).toBe("deploy it");
        expect(container.textContent).toContain("connection lost");

        await showItems(before, said("u2", "deploy it"));
        expect(draft()).toBeUndefined();
        expect(container.textContent).not.toContain("connection lost");
        expect(answers).toHaveLength(1);
    });

    test("a refused message stays, even next to the same words", async () => {
        const { container, answers, showItems, draft } = openChat();
        await showItems();
        await type("deploy it");
        await press(container, "Send");
        await settleWith(() => answers[0]?.reject(new RequestRefusedError("busy")));
        await showItems(said("u2", "deploy it"));
        expect(draft()).toBe("deploy it");
    });

    test("text typed while a message goes out doesn't bring that message back", async () => {
        const { container, answers, draft } = openChat();
        await type("first");
        await press(container, "Send");
        await type("first second");
        await settleWith(() => answers[0]?.resolve({}));
        expect(draft()).toBe("second");
        expect(mountedInputs.at(-1)?.value).toBe("second");
    });
});

describe("a text from another device", () => {
    const transport: SdkTransport = {
        sendRequest: async <TRes,>() => ({}) as TRes,
        subscribeEvents: () => () => {},
    };
    const arrive = (sessionKey: string, text: string) =>
        act(() =>
            useSdkSessionStore.getState().applyRemoteDraft(sessionKey, text, {
                draftId: "d1",
                revision: 2,
                confirmedText: text,
                pending: null,
                editedAt: null,
            }),
        );
    const cleared = () => mountedInputs.filter((entry) => entry.clearCalls > 0).length;

    test("shows in the open composer, in the same input", () => {
        const { container, sessionKey } = mountComposer(transport);
        arrive(sessionKey, "from the Mac");
        expect(mountedInputs.at(-1)?.value).toBe("from the Mac");
        expect(container.querySelector("textarea")?.value).toBe("from the Mac");
        expect(cleared()).toBe(0);
    });

    test("keeps the caret where the owner types, and lets the input measure the text again", async () => {
        nextFocused = true;
        const { sessionKey } = mountComposer(transport);
        await type("mine");
        const input = mountedInputs.at(-1);
        act(() => input?.onSelectionChange?.({ nativeEvent: { selection: { start: 2, end: 2 } } }));
        const typedStyle = JSON.stringify(mountedInputs.at(-1)?.style);
        arrive(sessionKey, "mine\n\ntheirs");
        expect(setSelectionCalls).toEqual([[2, 2]]);
        expect(JSON.stringify(mountedInputs.at(-1)?.style)).not.toBe(typedStyle);

        // The next one starts from there.
        arrive(sessionKey, "mine\n\ntheirs too");
        expect(setSelectionCalls).toEqual([
            [2, 2],
            [2, 2],
        ]);
    });

    test("leaves the caret of an input without the focus alone", () => {
        const { sessionKey } = mountComposer(transport);
        arrive(sessionKey, "from the Mac");
        expect(setSelectionCalls).toEqual([]);
    });

    test("a text that is sent or cleared elsewhere gets a new input, which keeps the focus", async () => {
        nextFocused = true;
        const { container, sessionKey } = mountComposer(transport);
        await type("half a thought");
        const input = container.querySelector("textarea");
        const typed = mountedInputs.at(-1);
        arrive(sessionKey, "");
        expect(container.querySelector("textarea")).not.toBe(input);
        expect(mountedInputs.at(-1)).toMatchObject({ value: "", autoFocus: true });
        expect(cleared()).toBe(1);
        // iOS puts the old text back into the old input.
        act(() => typed?.onChange?.({ nativeEvent: { text: "half a thought" } }));
        expect(useSdkSessionStore.getState().draftsBySession[sessionKey]).toBeUndefined();
    });

    test("the owner's own deleting and another chat keep the input", async () => {
        const { container, sessionKey, show } = mountComposer(transport);
        await type("a");
        const input = container.querySelector("textarea");
        await type("");
        expect(container.querySelector("textarea")).toBe(input);
        await type("a");
        act(() => useSdkSessionStore.getState().setDraft(sessionKey, "a"));
        show("s2");
        expect(cleared()).toBe(0);
    });

    test("a send whose emptied draft arrives before the answer replaces the input once", async () => {
        const answer = Promise.withResolvers<unknown>();
        const { container, sessionKey } = mountComposer({
            ...transport,
            sendRequest: async <TRes,>() => (await answer.promise) as TRes,
        });
        nextFocused = true;
        await type("Hello agent");
        const input = container.querySelector("textarea");
        await press(container, "Send");
        arrive(sessionKey, "");
        answer.resolve({});
        await settle();
        expect(container.querySelector("textarea")).not.toBe(input);
        expect(mountedInputs.at(-1)).toMatchObject({ value: "", autoFocus: true });
        expect(cleared()).toBe(1);
    });

    test("an own send replaces the input once", async () => {
        const { container } = mountComposer(transport);
        await type("Hello agent");
        await press(container, "Send");
        expect(mountedInputs.at(-1)?.value).toBe("");
        expect(cleared()).toBe(1);
    });
});

describe("Composer slash menu", () => {
    test("lists the agent's commands and filters them with one request", async () => {
        const { transport, commandRequests } = commandTransport({ s1: COMMANDS });
        const { container } = mountComposer(transport);
        focusInput();
        await type("/");
        expect(rowLabels(container)).toEqual([
            "/compact, Summarize the conversation",
            "/context, Show current context usage",
            "/unslop, Cut AI tells from any writing",
        ]);
        expect(container.textContent).toContain("Commands");
        expect(container.textContent).toContain("Skills");
        expect(container.textContent).toContain("<instructions>");
        // The label replaces the row's text for VoiceOver, so the arguments go in the hint.
        expect(
            Array.from(container.querySelectorAll("[aria-description]")).map((row) => [
                row.getAttribute("aria-label"),
                row.getAttribute("aria-description"),
            ]),
        ).toEqual([["/compact, Summarize the conversation", "<instructions>"]]);
        await type("/com");
        expect(rowLabels(container)).toEqual(["/compact, Summarize the conversation"]);
        expect(commandRequests()).toEqual([{ type: MSG.SDK_SESSION_COMMANDS, sessionId: "s1" }]);
    });

    test("uses the end of a text whose caret was not reported", async () => {
        const { transport } = commandTransport({ s1: COMMANDS });
        const { container, sessionKey } = mountComposer(transport);
        const setDraft = (text: string) =>
            act(() => useSdkSessionStore.getState().setDraft(sessionKey, text));
        focusInput();
        await type("/");
        setDraft("/un");
        expect(rowLabels(container)).toEqual(["/unslop, Cut AI tells from any writing"]);
        setDraft("/un x");
        expect(rowLabels(container)).toEqual([]);
    });

    test("takes the caret from an edit that leaves its offset in place", async () => {
        const { transport } = commandTransport({ s1: COMMANDS });
        const { container } = mountComposer(transport);
        focusInput();
        await type("/comx now", 4);
        // Forward delete: iOS sends no selection event, because the caret is still at 4.
        await type("/com now", 4);
        expect(rowLabels(container)).toEqual(["/compact, Summarize the conversation"]);
    });

    test("follows the caret and closes for a selection", async () => {
        const { transport } = commandTransport({ s1: COMMANDS });
        const { container } = mountComposer(transport);
        focusInput();
        await type("/com now");
        expect(rowLabels(container)).toEqual([]);
        moveCaret(3);
        await settle();
        expect(rowLabels(container)).toHaveLength(1);
        moveCaret(1, 4);
        expect(rowLabels(container)).toEqual([]);
    });

    test("a pressed row completes the draft and sends nothing", async () => {
        const { transport, prompts } = commandTransport({ s1: COMMANDS });
        const { container, sessionKey } = mountComposer(transport);
        const draft = () => useSdkSessionStore.getState().draftsBySession[sessionKey];
        focusInput();
        await type("/com");
        await press(container, "/compact, Summarize the conversation");
        expect(draft()).toBe("/compact ");
        expect(setSelectionCalls).toEqual([[9, 9]]);
        expect(rowLabels(container)).toEqual([]);

        // The text after the first word stays, with the caret in front of it.
        await type("/com keep the plan", 4);
        await press(container, "/compact, Summarize the conversation");
        expect(draft()).toBe("/compact keep the plan");
        expect(setSelectionCalls.at(-1)).toEqual([9, 9]);
        expect(rowLabels(container)).toEqual([]);

        // Picking the name that is already there changes no text, only the caret.
        moveCaret(8);
        await press(container, "/compact, Summarize the conversation");
        expect(draft()).toBe("/compact keep the plan");
        expect(setSelectionCalls).toHaveLength(3);
        expect(rowLabels(container)).toEqual([]);
        expect(prompts()).toEqual([]);
    });

    test("shows a loading row until the first list arrives", async () => {
        const answer = Promise.withResolvers<SdkCommand[]>();
        const { transport } = commandTransport({ s1: answer.promise });
        const { container } = mountComposer(transport);
        focusInput();
        await type("/");
        expect(container.textContent).toContain("Loading commands…");
        await act(async () => {
            answer.resolve(COMMANDS);
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(container.textContent).not.toContain("Loading commands…");
        expect(rowLabels(container)).toHaveLength(3);
    });

    test("shows neither a menu nor an error when the request fails", async () => {
        const { transport, commandRequests } = commandTransport({});
        const { container, sessionKey } = mountComposer(transport);
        focusInput();
        await type("/");
        expect(commandRequests()).toHaveLength(1);
        expect(rowLabels(container)).toEqual([]);
        expect(container.textContent).not.toContain("Loading commands…");
        expect(container.textContent).not.toContain("Unknown request");
        await type("/com");
        expect(useSdkSessionStore.getState().draftsBySession[sessionKey]).toBe("/com");
    });

    test("stays closed for a path and in a closed session", async () => {
        const { transport, commandRequests } = commandTransport({ s1: COMMANDS });
        const { container, sessionKey } = mountComposer(transport);
        focusInput();
        await type("/Users/me");
        expect(rowLabels(container)).toEqual([]);
        expect(commandRequests()).toEqual([]);

        const closed = sdkState([], [], {
            snapshotMeta: { state: "closed", turnStatus: null, activeTurnId: null },
        });
        act(() => useSdkSessionStore.setState({ sessions: { [sessionKey]: closed } }));
        await type("/");
        expect(rowLabels(container)).toEqual([]);
        expect(commandRequests()).toEqual([]);
    });

    test("closes when the input loses the focus and opens again with it", async () => {
        const { transport } = commandTransport({ s1: COMMANDS });
        const { container } = mountComposer(transport);
        await type("/");
        expect(rowLabels(container)).toEqual([]);
        focusInput();
        await settle();
        expect(rowLabels(container)).toHaveLength(3);
        act(() => mountedInputs.at(-1)?.onBlur?.());
        expect(rowLabels(container)).toEqual([]);
    });

    test("never shows another session's commands", async () => {
        const answer = Promise.withResolvers<SdkCommand[]>();
        const { transport, commandRequests } = commandTransport({
            s1: COMMANDS,
            s2: answer.promise,
        });
        const { container, show } = mountComposer(transport);
        focusInput();
        await type("/");
        expect(rowLabels(container)).toHaveLength(3);

        show("s2");
        expect(rowLabels(container)).toEqual([]);
        focusInput();
        await type("/");
        expect(rowLabels(container)).toEqual([]);
        expect(container.textContent).toContain("Loading commands…");
        expect(commandRequests().map(({ sessionId }) => sessionId)).toEqual(["s1", "s2"]);
        await act(async () => {
            answer.resolve([{ name: "review", description: "", kind: "command" }]);
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(rowLabels(container)).toEqual(["/review"]);
    });

    test("a refused send keeps the menu closed until the draft starts anew", async () => {
        const { transport } = commandTransport({ s1: COMMANDS });
        const refusing: SdkTransport = {
            ...transport,
            sendRequest: async <TRes,>(name: string, payload: unknown) => {
                if (name === MSG.SDK_SESSION_PROMPT) throw new Error("offline");
                return transport.sendRequest<TRes>(name, payload);
            },
        };
        const { container } = mountComposer(refusing);
        focusInput();
        await type("/compact");
        expect(rowLabels(container)).toHaveLength(1);
        await press(container, "Send");
        expect(container.textContent).toContain("offline");
        expect(rowLabels(container)).toEqual([]);
        await type("/compac");
        expect(rowLabels(container)).toEqual([]);
        await type("");
        await type("/");
        expect(rowLabels(container)).toHaveLength(3);
    });
});
