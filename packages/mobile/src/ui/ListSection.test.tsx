import { afterEach, expect, mock, test } from "bun:test";
import { bundledThemes } from "@taskflow/shared";
import { useState, type ReactNode } from "react";

import { act, createElement, createRoot } from "../lib/test-react";
import { buildMobileTheme } from "../lib/theme-build";

const Box = (props: { children?: ReactNode }) => createElement("div", null, props.children);
await mock.module("react-native", () => ({
    StyleSheet: { create: <T,>(styles: T): T => styles, hairlineWidth: 1 },
    View: Box,
}));
await mock.module("./AppText", () => ({ AppText: Box }));

const { ThemeProvider } = await import("../theme/ThemeProvider");
const { ListSection } = await import("./ListSection");

const theme = buildMobileTheme(bundledThemes[0].source);
const container = document.createElement("div");
const root = createRoot(container);
afterEach(() => act(() => root.unmount()));

function Row({ name }: { name: string }) {
    const [presses, setPresses] = useState(0);
    return createElement("button", { onClick: () => setPresses(presses + 1) }, `${name}${presses}`);
}
const show = (names: string[]) =>
    act(() =>
        root.render(
            <ThemeProvider theme={theme}>
                <ListSection>
                    {names.map((name) => (
                        <Row key={name} name={name} />
                    ))}
                </ListSection>
            </ThemeProvider>,
        ),
    );

test("a row keeps its state when another one arrives above it or leaves", () => {
    show(["a"]);
    act(() => container.querySelector("button")?.click());
    show(["b", "a"]);
    expect(container.textContent).toBe("b0a1");
    show(["a"]);
    expect(container.textContent).toBe("a1");
});
