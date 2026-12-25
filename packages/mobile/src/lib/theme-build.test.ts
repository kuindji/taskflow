import { describe, expect, test } from "bun:test";
import {
    bundledThemes,
    chatTileOpacity,
    contrastRatio,
    isLightColor,
    mixColors,
    type AnsiColors,
    type ThemeSource,
} from "@taskflow/shared";

import { buildMobileTheme, type MobileTheme } from "./theme-build";

function expectLegible(theme: MobileTheme, checkSelfTints = false) {
    expect(theme.isLight).toBe(isLightColor(theme.background));
    expect(theme.subtleSurface).toBe(mixColors(theme.foreground, theme.background, 0.04));
    expect(contrastRatio(theme.foreground, theme.background)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(theme.cardForeground, theme.card)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(theme.cardMutedForeground, theme.card)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(theme.mutedForeground, theme.background)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(theme.mutedForeground, theme.card)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(theme.warning, theme.background)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(theme.secondaryForeground, theme.secondary)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(theme.secondaryMutedForeground, theme.secondary)).toBeGreaterThanOrEqual(
        4.5,
    );
    expect(contrastRatio(theme.primaryForeground, theme.primary)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(theme.accentForeground, theme.accent)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(theme.successForeground, theme.success)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(theme.destructiveForeground, theme.destructive)).toBeGreaterThanOrEqual(
        4.5,
    );
    expect(contrastRatio(theme.selectedForeground, theme.selected)).toBeGreaterThanOrEqual(4.5);
    expect(
        contrastRatio(theme.destructiveTintForeground, theme.destructiveTint),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
        contrastRatio(theme.glassFallbackForeground, theme.glassFallbackFill),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
        contrastRatio(theme.glassFallbackMutedForeground, theme.glassFallbackFill),
    ).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(theme.dropdownForeground, theme.dropdownSurface)).toBeGreaterThanOrEqual(
        4.5,
    );
    expect(
        contrastRatio(theme.dropdownMutedForeground, theme.dropdownSurface),
    ).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(theme.gitAddText, theme.gitBadgeFill)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(theme.gitDelText, theme.gitBadgeFill)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(theme.gitBehindText, theme.gitBadgeFill)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(theme.behindPillText, theme.behindPillFill)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(theme.agentClaudeText, theme.agentClaudeFill)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(theme.agentCodexText, theme.agentCodexFill)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(theme.agentShellText, theme.agentShellFill)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(theme.userBubbleForeground, theme.userBubble)).toBeGreaterThanOrEqual(4.5);
    for (const color of [
        theme.ansiRed,
        theme.ansiGreen,
        theme.ansiYellow,
        theme.ansiBlue,
        theme.ansiMagenta,
        theme.ansiCyan,
        theme.chatAccent,
    ]) {
        expect(contrastRatio(color, theme.background)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(color, theme.card)).toBeGreaterThanOrEqual(4.5);
        if (checkSelfTints) {
            expect(contrastRatio(color, mixColors(color, theme.card, 0.14))).toBeGreaterThanOrEqual(
                4.5,
            );
        }
    }
    if (checkSelfTints) {
        expect(contrastRatio(theme.planAccent, theme.planTint)).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrastRatio(theme.selectedForeground, theme.selectedOnCard)).toBeGreaterThanOrEqual(
        4.5,
    );
    expect(contrastRatio(theme.requestPanelForeground, theme.requestPanel)).toBeGreaterThanOrEqual(
        4.5,
    );
}

function ansiOf(color: string, overrides: Partial<AnsiColors> = {}): AnsiColors {
    return {
        black: color,
        red: color,
        green: color,
        yellow: color,
        blue: color,
        magenta: color,
        cyan: color,
        white: color,
        brightBlack: color,
        brightRed: color,
        brightGreen: color,
        brightYellow: color,
        brightBlue: color,
        brightMagenta: color,
        brightCyan: color,
        brightWhite: color,
        ...overrides,
    };
}

function imported(colors: ThemeSource["colors"]): ThemeSource {
    return { version: 1, name: "Imported", origin: "imported", colors };
}

function bundled(id: string): ThemeSource {
    const record = bundledThemes.find((theme) => theme.id === id);
    if (!record) throw new Error(`no bundled theme ${id}`);
    return record.source;
}

describe("buildMobileTheme", () => {
    for (const { id, source } of bundledThemes) {
        test(`${id} is legible`, () => {
            expectLegible(buildMobileTheme(source), true);
        });
    }

    test("the chat tile is worked out on the background, which the chat sits on here", () => {
        for (const { source } of bundledThemes) {
            const theme = buildMobileTheme(source);
            expect(theme.chatTileOpacity).toBe(chatTileOpacity(theme.accent, theme.background));
            expect(theme.chatTileOpacity).toBeGreaterThan(0);
        }
    });

    test("Baby Sleep's own messages and chosen rows are neutral", () => {
        expect(buildMobileTheme(bundled("baby-sleep"))).toMatchObject({
            userBubble: "#342c35",
            selected: "#272225",
            selectedOnCard: "#362e37",
            requestPanel: "#1a151f",
        });
    });

    test("a theme without tints, or with one it can't read, uses its accent", () => {
        const source = bundled("journal-dark");
        const plain = buildMobileTheme(source);
        expect(plain.selected).toBe(mixColors(plain.accent, plain.background, 0.15));
        expect(plain.selectedOnCard).toBe(plain.selected);
        expect(plain.userBubble).toBe(mixColors(plain.accent, plain.background, 0.13));
        const unreadable = { "--row-selected": "color-mix(in oklab, red, blue)" };
        expect(
            buildMobileTheme({ ...source, overrides: { ...source.overrides, ...unreadable } })
                .selected,
        ).toBe(plain.selected);
    });

    test("lifts a card that equals the background (Gruvbox Dark)", () => {
        const source = bundled("gruvbox-dark");
        expect(source.colors.ansi.black).toBe(source.colors.background);
        const theme = buildMobileTheme(source);
        expect(theme.card).not.toBe(theme.background);
    });

    test("an imported grey-on-grey theme is legible", () => {
        for (const grey of ["#757575", "#767676", "#777777"]) {
            expectLegible(
                buildMobileTheme(
                    imported({
                        background: grey,
                        foreground: "#888888",
                        cursor: "#888888",
                        cursorText: grey,
                        selection: "#808080",
                        selectionText: "#888888",
                        ansi: ansiOf("#808080"),
                    }),
                ),
            );
        }
    });

    test("a light theme whose black is black keeps its card near the background", () => {
        const theme = buildMobileTheme(
            imported({
                background: "#fafafa",
                foreground: "#222222",
                cursor: "#222222",
                cursorText: "#fafafa",
                selection: "#e0e0e0",
                selectionText: "#222222",
                ansi: ansiOf("#555555", { black: "#000000" }),
            }),
        );
        expect(contrastRatio(theme.card, theme.background)).toBeLessThanOrEqual(1.25);
        expectLegible(theme);
    });

    test("reads rgb() overrides and falls back for unreadable ones", () => {
        const source = bundled("catppuccin-mocha");
        const theme = buildMobileTheme({
            ...source,
            overrides: {
                "--card": "rgb(250, 250, 250)",
                "--muted-foreground": "oklch(0.7 0.1 200)",
            },
        });
        // The light card is read, then pulled back near the dark background.
        expect(contrastRatio(theme.card, theme.background)).toBeLessThanOrEqual(1.25);
        // The muted foreground falls back to the derived token, which passes on its own.
        const plain = buildMobileTheme(source);
        expect(theme.mutedForeground).toBe(plain.mutedForeground);
        expectLegible(theme);
    });

    test("composites translucent overrides over the background", () => {
        const source = bundled("catppuccin-mocha");
        const theme = buildMobileTheme({
            ...source,
            overrides: { "--secondary": "rgba(255, 255, 255, 0.08)" },
        });
        expect(theme.secondary).toBe(mixColors("#ffffff", theme.background, 0.08));
        expectLegible(theme);
    });

    test("composites translucent text over the surface it is drawn on", () => {
        const source = bundled("catppuccin-mocha");
        const theme = buildMobileTheme({
            ...source,
            overrides: { "--secondary": "#e0e0e0", "--secondary-foreground": "rgb(0 0 0 / 70%)" },
        });
        expect(theme.secondaryForeground).toBe(mixColors("#000000", "#e0e0e0", 0.7));
        expectLegible(theme);
    });

    test("tints mix the status colours into the background", () => {
        const theme = buildMobileTheme(bundled("nordic"));
        expect(theme.warningTint).toBe(mixColors(theme.warning, theme.background, 0.14));
        expect(theme.infoTint).toBe(mixColors(theme.info, theme.background, 0.12));
        expect(theme.destructiveTint).toBe(mixColors(theme.destructive, theme.background, 0.14));
        expect(theme.hairline).toBe(mixColors(theme.border, theme.background, 0.8));
        expect(theme.gitBadgeFill).toBe(mixColors(theme.muted, theme.background, 0.68));
        expect(theme.behindPillFill).toBe(theme.infoTint);
    });

    test("classifies bundled dark and light themes via isLight", () => {
        expect(buildMobileTheme(bundled("catppuccin-mocha")).isLight).toBe(false);
        expect(buildMobileTheme(bundled("journal-dark")).isLight).toBe(false);
        expect(buildMobileTheme(bundled("journal-light")).isLight).toBe(true);
    });

    test("Baby Sleep, Journal Dark, and Journal Light preserve source palettes and ANSI contrast", () => {
        const babySleep = buildMobileTheme(bundled("baby-sleep"));
        expect(babySleep.background).toBe("#100d14");
        expect(babySleep.card).toBe("#211b27");
        expect(babySleep.accent).toBe("#ff9638");
        expect(babySleep.accentForeground).toBe("#211309");

        const journalDark = buildMobileTheme(bundled("journal-dark"));
        expect(journalDark.background).toBe("#090909");
        expect(journalDark.card).toBe("#1c1c1c");
        expect(journalDark.accent).toBe("#d97fa3");
        expect(journalDark.accentForeground).toBe("#090909");

        const journalLight = buildMobileTheme(bundled("journal-light"));
        expect(journalLight.background).toBe("#f2ede8");
        expect(journalLight.card).toBe("#ffffff");
        expect(journalLight.accent).toBe("#873355");
        expect(journalLight.accentForeground).toBe("#fcf4e6");

        for (const theme of [babySleep, journalDark, journalLight]) {
            for (const key of Object.keys(theme.ansi) as (keyof AnsiColors)[]) {
                expect(contrastRatio(theme.ansi[key], theme.card)).toBeGreaterThanOrEqual(3);
            }
        }
    });
});
