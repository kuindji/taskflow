import { afterEach, describe, expect, mock, test } from "bun:test";
import { forwardRef, useEffect, useImperativeHandle, useState, type ReactNode } from "react";
import { bundledThemes } from "@taskflow/shared";

import { act, createElement, createRoot } from "../lib/test-react";
import { buildMobileTheme } from "../lib/theme-build";

interface MeasureCall {
    callback: (x: number, y: number, width: number, height: number) => void;
    isHost: boolean;
}

const state = {
    deferMeasures: false,
    pendingMeasures: [] as MeasureCall[],
    layoutHandler: null as
        | ((event: { nativeEvent: { layout: { width: number; height: number } } }) => void)
        | null,
    focusedEvents: [] as string[],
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
            measureInWindow: (cb: (x: number, y: number, width: number, height: number) => void) => {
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

    return {
        AccessibilityInfo: {
            isReduceTransparencyEnabled: () => Promise.resolve(false),
            addEventListener: () => ({ remove: () => {} }),
            sendAccessibilityEvent: (_handle: unknown, eventType: string) => {
                state.focusedEvents.push(eventType);
            },
        },
        Keyboard: {
            addListener: () => ({ remove: () => {} }),
            dismiss: () => {},
        },
        Platform: { OS: "ios", Version: "18.4" },
        Pressable: (props: {
            children?: ReactNode;
            onPress?: () => void;
            disabled?: boolean;
            accessibilityLabel?: string;
            accessibilityState?: { expanded?: boolean; selected?: boolean; disabled?: boolean };
        }) =>
            createElement(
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
                props.children,
            ),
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
    state.focusedEvents.length = 0;
});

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

describe("Dropdown and DropdownHost", () => {
    test("stays open after clicking trigger, hides background for VoiceOver, and selects an option", async () => {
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
        const modalOverlay = container.querySelector('[data-a11y-modal="true"]');
        expect(modalOverlay).not.toBeNull();
        expect(container.querySelector('[data-a11y-hidden="true"]')).not.toBeNull();

        const secondOption = container.querySelector('button[aria-label="TheFloorr"]');
        expect(secondOption).not.toBeNull();
        expect(state.focusedEvents).toEqual(["focus"]);

        await act(async () => {
            secondOption?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await Promise.resolve();
        });

        expect(selectedValue).toBe("flr");
        expect(container.querySelector('[data-a11y-modal="true"]')).toBeNull();
        expect(trigger?.getAttribute("aria-expanded")).toBe("false");
        expect(state.focusedEvents).toEqual(["focus", "focus"]);
    });

    test("host resize during an in-flight measurement cancels the pending open", async () => {
        state.deferMeasures = true;
        const { container } = await mount(
            <DropdownHost>
                <Dropdown label="Project" value="tf" options={OPTIONS} onSelect={() => {}} />
            </DropdownHost>,
        );

        // Record initial layout size, then trigger open (measurement stays deferred).
        act(() => {
            state.layoutHandler?.({ nativeEvent: { layout: { width: 390, height: 720 } } });
        });
        const trigger = container.querySelector('button[aria-label="Project"]');
        await act(async () => {
            trigger?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await Promise.resolve();
        });
        expect(state.pendingMeasures).toHaveLength(2);

        // Resize the host while measurement is still in flight.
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
});
