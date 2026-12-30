import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "fs";
import { join } from "path";
import {
    DEFAULT_CHAT_FONT_FAMILY,
    DEFAULT_EDITOR_FONT_FAMILY,
    DEFAULT_GENERAL_FONT_FAMILY,
    DEFAULT_TERMINAL_FONT_FAMILY,
} from "@taskflow/shared";
import { BUNDLED_FONT_FAMILIES, primaryFontFamily } from "./fonts";

const css = readFileSync(join(import.meta.dir, "../styles/global.css"), "utf8");
const faces = [...css.matchAll(/@font-face \{[^}]*\}/g)].map(([rule]) => ({
    family: /font-family: "([^"]+)"/.exec(rule)?.[1] ?? "",
    file: /url\("([^"]+)"\)/.exec(rule)?.[1] ?? "",
}));

test("the listed families are the ones the app carries, with their files", () => {
    expect([...new Set(faces.map((face) => face.family))].sort()).toEqual(
        [...BUNDLED_FONT_FAMILIES].sort(),
    );
    for (const { file } of faces) {
        expect(existsSync(join(import.meta.dir, "../../public", file))).toBe(true);
    }
});

test("every default font is carried by the app", () => {
    for (const value of [
        DEFAULT_GENERAL_FONT_FAMILY,
        DEFAULT_CHAT_FONT_FAMILY,
        DEFAULT_TERMINAL_FONT_FAMILY,
        DEFAULT_EDITOR_FONT_FAMILY,
    ]) {
        expect(BUNDLED_FONT_FAMILIES).toContain(primaryFontFamily(value));
    }
});

test("a font list stands for its first family", () => {
    expect(primaryFontFamily("Rubik")).toBe("Rubik");
    expect(primaryFontFamily(`'Fira Code', monospace`)).toBe("Fira Code");
    expect(primaryFontFamily("")).toBe("");
});
