import { useEffect } from "react";
import { isLightColor } from "@taskflow/shared";
import { useThemeStore } from "../stores/theme-store";
import { updateMonacoTheme } from "../lib/monaco-theme";
import { deriveUiColors } from "../lib/theme-colors";

function useTheme(): void {
    // resolved is never null — theme store eagerly resolves the default theme
    const resolved = useThemeStore((s) => s.resolved);

    useEffect(() => {
        // Apply CSS variables to document root
        const root = document.documentElement;
        const variables = { ...resolved.css, ...deriveUiColors(resolved.css) };
        for (const [key, value] of Object.entries(variables)) {
            root.style.setProperty(key, value);
        }

        const mode = isLightColor(resolved.css["--background"]) ? "light" : "dark";
        root.dataset.theme = mode;
        root.style.colorScheme = mode;

        // Update Monaco theme
        updateMonacoTheme(resolved);

        // The next theme may not set all of these.
        return () => {
            for (const key of Object.keys(variables)) root.style.removeProperty(key);
        };
    }, [resolved]);
}

export { useTheme };
