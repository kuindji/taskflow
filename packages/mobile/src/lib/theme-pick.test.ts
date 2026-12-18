import { describe, expect, test } from "bun:test";
import { bundledThemes, DEFAULT_THEME_ID, type ThemeRecord } from "@taskflow/shared";
import { needsThemeRefetch, pickThemeRecord, themeSelectionNeedsFetch } from "./theme-pick";

const bundled = bundledThemes.find((t) => t.id !== DEFAULT_THEME_ID);
if (!bundled) throw new Error("need a second bundled theme");
const imported: ThemeRecord = {
    id: "imported-1",
    source: { ...bundled.source, name: "Mine", origin: "imported" },
};

describe("pickThemeRecord", () => {
    test("a bundled id returns that record", () => {
        expect(pickThemeRecord(bundled.id, []).id).toBe(bundled.id);
    });
    test("an id only in records (imported) returns it", () => {
        expect(pickThemeRecord("imported-1", [imported])).toBe(imported);
    });
    test("host records win over local bundled themes on id collision", () => {
        const hostImported: ThemeRecord = {
            id: bundled.id,
            source: { ...bundled.source, name: "Host Custom", origin: "imported" },
        };
        expect(pickThemeRecord(bundled.id, [hostImported])).toBe(hostImported);
    });
    test("an unknown or absent id returns the default bundled theme", () => {
        expect(pickThemeRecord("nope", [imported]).id).toBe(DEFAULT_THEME_ID);
        expect(pickThemeRecord(undefined, []).id).toBe(DEFAULT_THEME_ID);
    });
});

describe("needsThemeRefetch", () => {
    test("bundled → false; in records → false; unknown → true", () => {
        expect(needsThemeRefetch(bundled.id, [])).toBe(false);
        expect(needsThemeRefetch("imported-1", [imported])).toBe(false);
        expect(needsThemeRefetch("imported-2", [imported])).toBe(true);
        expect(needsThemeRefetch(undefined, [])).toBe(false);
    });
});

describe("themeSelectionNeedsFetch", () => {
    test("an unknown id fetches; a newly selected imported id fetches even when cached", () => {
        expect(themeSelectionNeedsFetch(bundled.id, "imported-2", [bundled, imported])).toBe(true);
        expect(themeSelectionNeedsFetch(bundled.id, "imported-1", [bundled, imported])).toBe(true);
    });
    test("an id absent from an older host's list fetches even if bundled locally", () => {
        const journalLight = bundledThemes.find((t) => t.id === "journal-light");
        if (!journalLight) throw new Error("expected journal-light bundled theme");
        expect(themeSelectionNeedsFetch(bundled.id, journalLight.id, [bundled, imported])).toBe(
            true,
        );
    });
    test("an unchanged imported id or a host-advertised bundled id doesn't", () => {
        expect(themeSelectionNeedsFetch("imported-1", "imported-1", [bundled, imported])).toBe(
            false,
        );
        expect(themeSelectionNeedsFetch("imported-1", bundled.id, [bundled, imported])).toBe(false);
        expect(themeSelectionNeedsFetch("x", undefined, [])).toBe(false);
        expect(themeSelectionNeedsFetch(undefined, bundled.id, [])).toBe(false);
    });
});
