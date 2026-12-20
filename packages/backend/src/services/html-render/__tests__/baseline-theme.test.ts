import { test, expect } from "bun:test";
import { htmlRenderBaselineTheme } from "../baseline-theme";
test("both baseline themes provide all guide variables and fonts", () => {
    for (const theme of Object.values(htmlRenderBaselineTheme())) {
        for (const name of [
            "background",
            "foreground",
            "muted",
            "card",
            "popover",
            "secondary",
            "border",
            "ring",
            "primary",
            "accent",
            "destructive",
            "warning",
            "success",
            "info",
            "code-background",
            "code-foreground",
            "muted-foreground",
            "card-foreground",
            "popover-foreground",
            "secondary-foreground",
            "primary-foreground",
            "accent-foreground",
            "destructive-foreground",
            "warning-foreground",
            "success-foreground",
            "info-foreground",
            "accent-surface",
            "accent-surface-foreground",
            "destructive-surface",
            "warning-surface",
            "radius",
            "font-sans",
            "font-mono",
            ...Array.from({ length: 6 }, (_, i) => `chart-${i + 1}`),
        ])
            expect(theme.variables["--" + name]).toBeDefined();
    }
});
