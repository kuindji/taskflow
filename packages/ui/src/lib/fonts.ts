/** The families of the `@font-face` rules in `global.css`: they work without being installed. */
export const BUNDLED_FONT_FAMILIES: readonly string[] = [
    "CaskaydiaCove Nerd Font",
    "CaskaydiaCove Nerd Font Mono",
    "JetBrainsMono Nerd Font",
    "Rubik",
];

function fontFamilies(value: string): string[] {
    return value
        .split(",")
        .map((family) => family.trim().replace(/^(["'])(.*)\1$/, "$2"))
        .filter(Boolean);
}

/** The first family of a CSS font list: the font a setting stands for, without its fallbacks. */
export function primaryFontFamily(value: string): string {
    return fontFamilies(value)[0] ?? "";
}

/**
 * Calls back when a font file finishes loading. Text drawn on a canvas, or measured once, keeps
 * the fallback font until it is told. `uses` says if a font list has one of the loaded families.
 */
export function onFontsLoaded(callback: (uses: (value: string) => boolean) => void): () => void {
    if (typeof document === "undefined" || !("fonts" in document)) return () => {};
    const handleLoaded = (event: FontFaceSetLoadEvent) => {
        const loaded = new Set(event.fontfaces.map((face) => primaryFontFamily(face.family)));
        if (loaded.size === 0) return;
        callback((value) => fontFamilies(value).some((family) => loaded.has(family)));
    };
    document.fonts.addEventListener("loadingdone", handleLoaded);
    return () => document.fonts.removeEventListener("loadingdone", handleLoaded);
}
