// Adapted from t3code (MIT, https://github.com/pingdotgg/t3code, 33ee8713): apps/web/src/components/chat/markdownFragments.ts
// Kept apart from markdownFragments.ts, which uses the DOM, so the DOM-free core can split markdown.

// GitHub keeps Ruby's \p{Word} (UTS #18 \w), spaces and hyphens.
export function githubHeadingSlug(text: string): string {
    return text
        .trim()
        .toLowerCase()
        .replace(/[^\p{Alphabetic}\p{M}\p{Nd}\p{Pc}\p{Join_Control} -]/gu, "")
        .replace(/ /g, "-");
}
