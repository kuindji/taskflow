import { afterEach, describe, expect, mock, test } from "bun:test";
import { forwardRef, useEffect, useImperativeHandle, useState, type ReactNode } from "react";
import { bundledThemes } from "@taskflow/shared";

import { act, createElement, createRoot } from "../lib/test-react";
import { buildMobileTheme } from "../lib/theme-build";

interface MeasureCall {
    callback: (x: number, y: number, width: number, height: number) => void;
    isHost: boolean;
}

interface FocusRecord {
    readonly targetLabel: string | null;
    readonly targetRole: string | null;
    readonly eventType: string;
    readonly backgroundHiddenAtFocusTime: boolean;
}

const state = {
    deferMeasures: false,
    pendingMeasures: [] as MeasureCall[],
    layoutHandler: null as
        ((event: { nativeEvent: { layout: { width: number; height: number } } }) => void) | null,
    keyboardListeners: new Map<string, Set<() => void>>(),
    focusedEvents: [] as FocusRecord[],
};

await mock.module("react-native", () => {
    const View = forwardRef(function MockView(
        props: {
            children?: ReactNode;
            onLayout?: (event: {
                nativeEvent: { layout: { width: number; height: number } };
            }) => void;
            accessibilityElementsHidden?: boolean;
            accessibilityViewIsModal?: boolean;
            importantForAccessibility?: string;
            style?: unknown;
        },
        ref,
    ) {
        const isHost = typeof props.onLayout === "function";
        const { onLayout } = props;
        useEffect(() => {
            if (isHost && onLayout) {
                state.layoutHandler = onLayout;
            }
        }, [isHost, onLayout]);
        useImperativeHandle(ref, () => ({
            __role: "view",
            __label: null,
            measureInWindow: (
                cb: (x: number, y: number, width: number, height: number) => void,
            ) => {
                if (state.deferMeasures) {
                    state.pendingMeasures.push({ callback: cb, isHost });
                    return;
                }
                if (isHost) {
                    cb(0, 0, 390, 720);
                } else {
                    cb(16, 120, 358, 44);
                }
            },
        }));
        return createElement(
            "div",
            {
                "data-a11y-hidden": props.accessibilityElementsHidden ? "true" : undefined,
                "data-a11y-modal": props.accessibilityViewIsModal ? "true" : undefined,
                "data-important": props.importantForAccessibility,
            },
            props.children,
        );
    });

    const Pressable = forwardRef(function MockPressable(
        props: {
            children?: ReactNode | ((state: { pressed: boolean }) => ReactNode);
            onPress?: () => void;
            disabled?: boolean;
            accessibilityRole?: string;
            accessibilityLabel?: string;
            accessibilityState?: { expanded?: boolean; selected?: boolean; disabled?: boolean };
        },
        ref,
    ) {
        useImperativeHandle(ref, () => ({
            __role: props.accessibilityRole ?? "button",
            __label: props.accessibilityLabel ?? null,
        }));
        const content =
            typeof props.children === "function"
                ? props.children({ pressed: false })
                : props.children;
        return createElement(
            "button",
            {
                type: "button",
                disabled: props.disabled,
                "aria-label": props.accessibilityLabel,
                "aria-expanded": props.accessibilityState?.expanded ? "true" : "false",
                "aria-selected": props.accessibilityState?.selected ? "true" : undefined,
                onClick: () => {
                    if (!props.disabled) props.onPress?.();
                },
            },
            content,
        );
    });

    return {
        AccessibilityInfo: {
            isReduceTransparencyEnabled: () => Promise.resolve(false),
            addEventListener: () => ({ remove: () => {} }),
            sendAccessibilityEvent: (
                handle: { __role?: string; __label?: string | null } | null,
                eventType: string,
            ) => {
                state.focusedEvents.push({
                    targetLabel: handle?.__label ?? null,
                    targetRole: handle?.__role ?? null,
                    eventType,
                    backgroundHiddenAtFocusTime:
                        document.querySelector('[data-a11y-hidden="true"]') !== null,
                });
            },
        },
        Keyboard: {
            addListener: (event: string, cb: () => void) => {
                let set = state.keyboardListeners.get(event);
                if (!set) {
                    set = new Set();
                    state.keyboardListeners.set(event, set);
                }
                set.add(cb);
                return {
                    remove: () => {
                        set?.delete(cb);
                    },
                };
            },
            dismiss: () => {},
        },
        Platform: { OS: "ios", Version: "18.4" },
        Pressable,
        ScrollView: (props: { children?: ReactNode }) => createElement("div", null, props.children),
        StyleSheet: {
            absoluteFill: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
            create: <T extends Record<string, unknown>>(styles: T): T => styles,
            hairlineWidth: 1,
        },
        Text: (props: { children?: ReactNode }) => createElement("span", null, props.children),
        View,
    };
});

await mock.module("react-native-safe-area-context", () => ({
    useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

await mock.module("expo-haptics", () => ({
    selectionAsync: () => Promise.resolve(),
}));

await mock.module("expo-glass-effect", () => ({
    GlassView: (props: { children?: ReactNode }) => createElement("div", null, props.children),
    isGlassEffectAPIAvailable: () => false,
    isLiquidGlassAvailable: () => false,
}));

await mock.module("react-native-svg", () => ({
    parse: () => ({ tag: "svg", props: {}, children: [] }),
    SvgAst: () => createElement("svg", null),
}));

const { ThemeProvider } = await import("../theme/ThemeProvider");
const { Dropdown, DropdownHost } = await import("./Dropdown");
const { GlassMenuButton } = await import("./GlassMenuButton");

const deusTheme = buildMobileTheme(
    bundledThemes.find((t) => t.id === "deus")?.source ?? bundledThemes[0].source,
);

const cleanups: (() => void)[] = [];

afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
    document.body.innerHTML = "";
    state.deferMeasures = false;
    state.pendingMeasures.length = 0;
    state.layoutHandler = null;
    state.keyboardListeners.clear();
    state.focusedEvents.length = 0;
});

function emitKeyboard(event: string): void {
    const set = state.keyboardListeners.get(event);
    if (!set) return;
    for (const cb of [...set]) cb();
}

async function flushMicrotasks(): Promise<void> {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
    });
}

function flushDeferredMeasures(): void {
    const calls = state.pendingMeasures.splice(0);
    for (const call of calls) {
        if (call.isHost) {
            call.callback(0, 0, 390, 720);
        } else {
            call.callback(16, 120, 358, 44);
        }
    }
}

async function mount(node: ReactNode) {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
        root.render(<ThemeProvider theme={deusTheme}>{node}</ThemeProvider>);
        await Promise.resolve();
    });
    cleanups.push(() => act(() => root.unmount()));
    return { container, root };
}

const OPTIONS = [
    { value: "tf", label: "Taskflow", codeWell: "TF", meta: "(main)" },
    { value: "flr", label: "TheFloorr", codeWell: "FLR", meta: "(master)" },
] as const;

const UPDATED_OPTIONS = [
    { value: "tf", label: "Taskflow Fresh", codeWell: "TF", meta: "(main)" },
    { value: "jrn", label: "Journal", codeWell: "JRN", meta: "(main)" },
] as const;

describe("Dropdown and DropdownHost", () => {
    test("stays open, focuses accessible option Pressable, and restores focus to trigger Pressable after close commits", async () => {
        let selectedValue = "tf";
        function Harness() {
            const [value, setValue] = useState("tf");
            return (
                <DropdownHost>
                    <Dropdown
                        label="Project"
                        value={value}
                        options={OPTIONS}
                        onSelect={(next) => {
                            selectedValue = next;
                            setValue(next);
                        }}
                    />
                </DropdownHost>
            );
        }

        const { container } = await mount(<Harness />);
        const trigger = container.querySelector('button[aria-label="Project"]');
        expect(trigger).not.toBeNull();
        expect(trigger?.getAttribute("aria-expanded")).toBe("false");

        await act(async () => {
            trigger?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await Promise.resolve();
        });
        await flushMicrotasks();

        // Popover stays mounted (regression check for cleanup firing on context openId change).
        expect(trigger?.getAttribute("aria-expanded")).toBe("true");
        expect(container.querySelector('[data-a11y-modal="true"]')).not.toBeNull();
        expect(container.querySelector('[data-a11y-hidden="true"]')).not.toBeNull();

        // Opening focuses the selected option Pressable while background is hidden.
        expect(state.focusedEvents).toEqual([
            {
                targetLabel: "Taskflow",
                targetRole: "button",
                eventType: "focus",
                backgroundHiddenAtFocusTime: true,
            },
        ]);

        const secondOption = container.querySelector('button[aria-label="TheFloorr"]');
        expect(secondOption).not.toBeNull();

        await act(async () => {
            secondOption?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await Promise.resolve();
        });

        expect(selectedValue).toBe("flr");
        expect(container.querySelector('[data-a11y-modal="true"]')).toBeNull();
        expect(trigger?.getAttribute("aria-expanded")).toBe("false");
        // Restoring focus targets the trigger Pressable AFTER the form is exposed again.
        expect(state.focusedEvents).toEqual([
            {
                targetLabel: "Taskflow",
                targetRole: "button",
                eventType: "focus",
                backgroundHiddenAtFocusTime: true,
            },
            {
                targetLabel: "Project",
                targetRole: "button",
                eventType: "focus",
                backgroundHiddenAtFocusTime: false,
            },
        ]);
    });

    test("host resize during an in-flight measurement cancels the pending open", async () => {
        state.deferMeasures = true;
        const { container } = await mount(
            <DropdownHost>
                <Dropdown label="Project" value="tf" options={OPTIONS} onSelect={() => {}} />
            </DropdownHost>,
        );

        act(() => {
            state.layoutHandler?.({ nativeEvent: { layout: { width: 390, height: 720 } } });
        });
        const trigger = container.querySelector('button[aria-label="Project"]');
        await act(async () => {
            trigger?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await Promise.resolve();
        });
        expect(state.pendingMeasures).toHaveLength(2);

        act(() => {
            state.layoutHandler?.({ nativeEvent: { layout: { width: 720, height: 390 } } });
        });

        await act(async () => {
            flushDeferredMeasures();
            await Promise.resolve();
        });

        expect(container.querySelector('[data-a11y-modal="true"]')).toBeNull();
    });

    test("disabling the trigger during an in-flight measurement cancels the open", async () => {
        state.deferMeasures = true;
        function renderTree(disabled: boolean) {
            return (
                <ThemeProvider theme={deusTheme}>
                    <DropdownHost>
                        <Dropdown
                            label="Project"
                            value="tf"
                            options={OPTIONS}
                            disabled={disabled}
                            onSelect={() => {}}
                        />
                    </DropdownHost>
                </ThemeProvider>
            );
        }

        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        await act(async () => {
            root.render(renderTree(false));
            await Promise.resolve();
        });
        cleanups.push(() => act(() => root.unmount()));

        const trigger = container.querySelector('button[aria-label="Project"]');
        await act(async () => {
            trigger?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await Promise.resolve();
        });
        expect(state.pendingMeasures).toHaveLength(2);

        await act(async () => {
            root.render(renderTree(true));
            await Promise.resolve();
        });

        await act(async () => {
            flushDeferredMeasures();
            await Promise.resolve();
        });

        expect(container.querySelector('[data-a11y-modal="true"]')).toBeNull();
    });

    test("keyboard-hide animation frame respects disabling and refreshes options before mounting", async () => {
        const queuedFrames: Map<number, FrameRequestCallback> = new Map();
        let nextFrameId = 1;
        const origRaf = globalThis.requestAnimationFrame;
        const origCancelRaf = globalThis.cancelAnimationFrame;
        globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
            const id = nextFrameId++;
            queuedFrames.set(id, cb);
            return id;
        };
        globalThis.cancelAnimationFrame = (id: number | null | undefined) => {
            if (typeof id === "number") queuedFrames.delete(id);
        };
        cleanups.push(() => {
            globalThis.requestAnimationFrame = origRaf;
            globalThis.cancelAnimationFrame = origCancelRaf;
        });

        function renderTree(
            disabled: boolean,
            options: readonly { value: string; label: string; codeWell?: string; meta?: string }[],
        ) {
            return (
                <ThemeProvider theme={deusTheme}>
                    <DropdownHost>
                        <Dropdown
                            label="Project"
                            value="tf"
                            options={options}
                            disabled={disabled}
                            onSelect={() => {}}
                        />
                    </DropdownHost>
                </ThemeProvider>
            );
        }

        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        await act(async () => {
            root.render(renderTree(false, OPTIONS));
            await Promise.resolve();
        });
        cleanups.push(() => act(() => root.unmount()));

        // Case A: keyboard visible -> tap open -> keyboardDidHide -> disable before rAF fires.
        emitKeyboard("keyboardDidShow");
        const trigger = container.querySelector('button[aria-label="Project"]');
        await act(async () => {
            trigger?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await Promise.resolve();
        });
        emitKeyboard("keyboardDidHide");
        expect(queuedFrames.size).toBe(1);

        await act(async () => {
            root.render(renderTree(true, UPDATED_OPTIONS));
            await Promise.resolve();
        });
        // Disabling cancelled the pending rAF.
        expect(queuedFrames.size).toBe(0);
        expect(container.querySelector('[data-a11y-modal="true"]')).toBeNull();

        // Case B: re-enable, keyboard visible -> tap open -> keyboardDidHide -> update options before rAF fires.
        await act(async () => {
            root.render(renderTree(false, OPTIONS));
            await Promise.resolve();
        });
        emitKeyboard("keyboardDidShow");
        await act(async () => {
            trigger?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await Promise.resolve();
        });
        emitKeyboard("keyboardDidHide");
        expect(queuedFrames.size).toBe(1);

        await act(async () => {
            root.render(renderTree(false, UPDATED_OPTIONS));
            await Promise.resolve();
        });

        // Flush rAF: menu must mount with the refreshed UPDATED_OPTIONS, not stale OPTIONS.
        await act(async () => {
            for (const cb of [...queuedFrames.values()]) cb(16);
            queuedFrames.clear();
            await Promise.resolve();
        });
        await flushMicrotasks();

        expect(container.querySelector('[data-a11y-modal="true"]')).not.toBeNull();
        expect(container.querySelector('button[aria-label="Taskflow Fresh"]')).not.toBeNull();
        expect(container.querySelector('button[aria-label="Journal"]')).not.toBeNull();
        expect(container.querySelector('button[aria-label="TheFloorr"]')).toBeNull();
    });

    test("GlassMenuButton focuses the first enabled option and omits trigger focus restore on action select", async () => {
        const picked: string[] = [];
        const { container } = await mount(
            <DropdownHost>
                <GlassMenuButton
                    accessibilityLabel="More actions"
                    options={[
                        { value: "new-task", label: "New task", icon: "plus", disabled: true },
                        { value: "archived", label: "Archived tasks", icon: "archive" },
                    ]}
                    onSelect={(value) => picked.push(value)}
                />
            </DropdownHost>,
        );

        const trigger = container.querySelector('button[aria-label="More actions"]');
        expect(trigger).not.toBeNull();
        await act(async () => {
            trigger?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await Promise.resolve();
        });
        await flushMicrotasks();

        // Disabled option 0 ("New task") is skipped; focus lands on the first enabled option.
        expect(state.focusedEvents).toEqual([
            {
                targetLabel: "Archived tasks",
                targetRole: "button",
                eventType: "focus",
                backgroundHiddenAtFocusTime: true,
            },
        ]);

        const archived = container.querySelector('button[aria-label="Archived tasks"]');
        await act(async () => {
            archived?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await Promise.resolve();
        });

        expect(picked).toEqual(["archived"]);
        // Action mode does not restore focus to the trigger when selecting an action.
        expect(state.focusedEvents).toHaveLength(1);
    });
});
