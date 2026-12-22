import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { shortTabLabel, TAB_LABEL_MAX } from "./tab-label";

const FAMILY = "👨‍👩‍👧‍👦";

describe("shortTabLabel", () => {
    it("keeps a label of up to 24 characters", () => {
        expect(TAB_LABEL_MAX).toBe(24);
        expect(shortTabLabel("Claude")).toBe("Claude");
        expect(shortTabLabel("a".repeat(24))).toBe("a".repeat(24));
    });

    it("cuts a longer one to 23 characters and an ellipsis", () => {
        expect(shortTabLabel("a".repeat(25))).toBe(`${"a".repeat(23)}…`);
    });

    it("leaves no space before the ellipsis", () => {
        expect(shortTabLabel(`${"a".repeat(22)} bcdef`)).toBe(`${"a".repeat(22)}…`);
    });

    it("counts an emoji as one character and never splits it", () => {
        expect(shortTabLabel(FAMILY.repeat(24))).toBe(FAMILY.repeat(24));
        expect(shortTabLabel(`${"a".repeat(22)}${FAMILY}bc`)).toBe(`${"a".repeat(22)}${FAMILY}…`);
        expect(shortTabLabel(`${"a".repeat(23)}${FAMILY}bc`)).toBe(`${"a".repeat(23)}…`);
    });
});

describe("shortTabLabel without Intl.Segmenter", () => {
    const original = Object.getOwnPropertyDescriptor(Intl, "Segmenter");
    beforeAll(() => {
        Reflect.deleteProperty(Intl, "Segmenter");
    });
    afterAll(() => {
        if (original) Object.defineProperty(Intl, "Segmenter", original);
    });

    it.each([FAMILY, "👍🏽", "🇳🇱", "❤️", "e\u0301", "🏴󠁧󠁢󠁳󠁣󠁴󠁿"])("does not split %s", (character) => {
        expect("Segmenter" in Intl).toBe(false);
        const kept = `${"a".repeat(22)}${character}`;
        expect(shortTabLabel(character.repeat(24))).toBe(character.repeat(24));
        expect(shortTabLabel(`${kept}bc`)).toBe(`${kept}…`);
        expect(shortTabLabel(`${"a".repeat(23)}${character}bc`)).toBe(`${"a".repeat(23)}…`);
    });
});
