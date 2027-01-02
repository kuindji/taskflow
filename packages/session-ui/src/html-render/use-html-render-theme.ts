// Ported from t3code (MIT): apps/web/src/hooks/useHtmlRenderTheme.ts at 6e8a3394 (live HTML render theme hook).
import { useSyncExternalStore } from "react";
import {
    HTML_RENDER_DEFAULT_FONTS,
    htmlRenderThemeFromCssVariables,
    type HtmlRenderTheme,
} from "@taskflow/shared";

const THEME_CSS_VARIABLES = [
    "--background",
    "--foreground",
    "--card",
    "--card-foreground",
    "--popover",
    "--popover-foreground",
    "--primary",
    "--primary-foreground",
    "--secondary",
    "--secondary-foreground",
    "--accent",
    "--accent-foreground",
    "--muted",
    "--muted-foreground",
    "--destructive",
    "--destructive-foreground",
    "--success",
    "--success-foreground",
    "--warning",
    "--warning-foreground",
    "--info",
    "--info-foreground",
    "--border",
    "--input",
    "--ring",
    "--chart-1",
    "--chart-2",
    "--chart-3",
    "--chart-4",
    "--chart-5",
] as const;

let cachedKey: string | null = null;
let cachedTheme: HtmlRenderTheme | null = null;
let cacheValid = false;
const themeListeners = new Set<() => void>();
let sharedObserver: MutationObserver | null = null;

function readDocumentThemeSnapshot(): HtmlRenderTheme {
    if (typeof document === "undefined" || typeof getComputedStyle === "undefined") {
        if (cachedKey === "ssr" && cachedTheme) return cachedTheme;
        cachedKey = "ssr";
        cachedTheme = htmlRenderThemeFromCssVariables({}, "dark", HTML_RENDER_DEFAULT_FONTS);
        return cachedTheme;
    }

    if (cacheValid && cachedTheme && sharedObserver !== null) {
        return cachedTheme;
    }

    const root = document.documentElement;
    const appearance: "dark" | "light" = root.dataset.theme === "light" ? "light" : "dark";
    const computed = getComputedStyle(root);
    const vars: Record<string, string> = {};
    for (const name of THEME_CSS_VARIABLES) {
        const value = computed.getPropertyValue(name).trim();
        if (value) vars[name] = value;
    }

    const key = `${appearance}|${THEME_CSS_VARIABLES.map((name) => vars[name] ?? "").join("|")}`;
    if (key === cachedKey && cachedTheme) {
        cacheValid = sharedObserver !== null;
        return cachedTheme;
    }
    cachedKey = key;
    cachedTheme = htmlRenderThemeFromCssVariables(vars, appearance, HTML_RENDER_DEFAULT_FONTS);
    cacheValid = sharedObserver !== null;
    return cachedTheme;
}

function subscribeDocumentTheme(onChange: () => void): () => void {
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") {
        return () => {};
    }
    themeListeners.add(onChange);
    if (!sharedObserver) {
        cacheValid = false;
        sharedObserver = new MutationObserver(() => {
            cacheValid = false;
            for (const listener of [...themeListeners]) listener();
        });
        sharedObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["style", "class", "data-theme"],
        });
    }
    return () => {
        themeListeners.delete(onChange);
        if (themeListeners.size === 0 && sharedObserver) {
            sharedObserver.disconnect();
            sharedObserver = null;
            cacheValid = false;
        }
    };
}

export function useHtmlRenderTheme(): HtmlRenderTheme {
    return useSyncExternalStore(
        subscribeDocumentTheme,
        readDocumentThemeSnapshot,
        readDocumentThemeSnapshot,
    );
}
