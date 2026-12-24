import { afterEach, expect, mock, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { bundledThemes, deriveTheme } from "@taskflow/shared";
import { useThemeStore } from "../stores/theme-store";

// Monaco doesn't load without a real browser, and nothing here needs it.
void mock.module("../lib/monaco-theme", () => ({ updateMonacoTheme: () => {} }));
const { useTheme } = await import("./useTheme");

// @ts-expect-error react act env flag, no upstream type for this global
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const TINTS = ["--message-fill", "--message-border", "--row-selected", "--row-hover", "--row-ring"];
const cleanups: (() => void)[] = [];

afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
});

function resolvedTheme(name: string) {
    const record = bundledThemes.find((theme) => theme.source.name === name);
    if (!record) throw new Error(`No theme ${name}`);
    return deriveTheme(record.source);
}

function Host() {
    useTheme();
    return null;
}

test("a theme's own tints go away with it", () => {
    const style = document.documentElement.style;
    const set = () => TINTS.filter((name) => style.getPropertyValue(name) !== "");
    useThemeStore.setState({ resolved: resolvedTheme("Baby Sleep") });
    const root = createRoot(document.createElement("div"));
    cleanups.push(() => act(() => root.unmount()));
    act(() => root.render(<Host />));
    expect(set()).toEqual(TINTS);

    const dracula = resolvedTheme("Dracula");
    act(() => useThemeStore.setState({ resolved: dracula }));
    expect(set()).toEqual([]);
    expect(style.getPropertyValue("--background")).toBe(dracula.css["--background"]);
});
