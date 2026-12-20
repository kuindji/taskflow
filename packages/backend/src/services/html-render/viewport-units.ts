// Ported from t3code (MIT): apps/server/src/htmlRender/HtmlRender.ts at 6e8a3394 (local page preparation).
import { decodeHtmlAttribute } from "./html-attribute";
import { HtmlRenderError } from "./errors";
const TAG_BODY = String.raw`(?:=[\t\n\f\r ]*(?:"[^"]*(?:"|$)|'[^']*(?:'|$)|[^\s>]*)|[^>])*`;
const HTML_CSS_SOURCE = new RegExp(
    String.raw`<!--(?:-?>|[\s\S]*?(?:--!?>|$))|<script(?=[\s/>])(${TAG_BODY})(?:>|$)([\s\S]*?)(?:<\/script\s*>|$)|<style(?=[\s/>])${TAG_BODY}(?:>|$)([\s\S]*?)(?:<\/style\s*>|$)|<[a-z](${TAG_BODY})`,
    "gi",
);
// Inside a tag, skip other attributes' quoted values, such as a title that mentions style=.
// A quote opens a value only right after `=`; an unquoted value such as `it's` or `a="b` runs to a space.
const TAG_STYLE =
    /\sstyle\s*=\s*(?:"([^"]*)(?:"|$)|'([^']*)(?:'|$)|([^\s>]+))|=\s*(?:"[^"]*(?:"|$)|'[^']*(?:'|$)|[^\s>]*)/gi;
// A script is not markup, so take any style block or attribute it spells out.
const SCRIPT_STYLE =
    /<!--[\s\S]*?(?:-->|$)|<style(?=[\s/>])[^>]*(?:>|$)([\s\S]*?)(?:<\/style\s*>|$)|\sstyle\s*=\s*(?:"([^"]*)(?:"|$)|'([^']*)(?:'|$)|([^\s>]+))/gi;
// vb and vmax follow the frame height too; vmin stays, as the frame width caps it.
const VIEWPORT_HEIGHT_LENGTH = String.raw`[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?[sld]?v(?:h|b|max)(?![\w-])`;
// The lookbehind skips base64 runs, such as an inlined image that happens to contain "1vh",
// and identifiers such as `.h-100vmax` or `.h\+100vh`, while signed and scientific-notation lengths still count.
const VIEWPORT_HEIGHT_UNIT = new RegExp(String.raw`(?<![\w.+/\\-])${VIEWPORT_HEIGHT_LENGTH}`, "i");
// In CSS, skip comments, strings (ended by a newline, as CSS does) and unquoted url() bodies whole,
// so a length may follow `/`, as in `*/100vh` or `14px/3vh`. Escapes go first, running on
// through their identifier (`.h\/100vh`): after one, a quote or `/*` is plain text.
const CSS_VIEWPORT_HEIGHT_UNIT = new RegExp(
    String.raw`\\[\s\S][\w-]*|url\((?!\s*["'])[^)]*\)?|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\(?:\r\n|[\s\S])|[^"\\\r\n\f])*"?|'(?:\\(?:\r\n|[\s\S])|[^'\\\r\n\f])*'?|((?<![\w.+\\-])${VIEWPORT_HEIGHT_LENGTH})`,
    "gi",
);

const findInCss = (css: string) => {
    for (const [, found] of css.matchAll(CSS_VIEWPORT_HEIGHT_UNIT)) {
        if (found !== undefined) return found;
    }
    return undefined;
};

// A style attribute is CSS once its character references are decoded.
const findInStyleAttributes = (tag: string) => {
    for (const [, ...values] of tag.matchAll(TAG_STYLE)) {
        for (const css of values) {
            const found = css === undefined ? undefined : findInCss(decodeHtmlAttribute(css, true));
            if (found !== undefined) return found;
        }
    }
    return undefined;
};

// Scripts hold their own quotes, so what they write is not parsed as CSS strings.
const findInScript = (script: string) => {
    for (const [, ...captures] of script.matchAll(SCRIPT_STYLE)) {
        for (const css of captures) {
            const found = css === undefined ? undefined : VIEWPORT_HEIGHT_UNIT.exec(css)?.[0];
            if (found !== undefined) return found;
        }
    }
    // Direct DOM style assignments are script strings rather than CSS source.
    for (const match of script.matchAll(
        /\.style\.[a-z]+\s*=\s*(?:"([^"\r\n]*)"|'([^'\r\n]*)')/gi,
    )) {
        const found = VIEWPORT_HEIGHT_UNIT.exec(match[1] ?? match[2] ?? "")?.[0];
        if (found !== undefined) return found;
    }
    return undefined;
};

export const rejectViewportHeight = (html: string): void => {
    for (const [, scriptTag, script, sheet, tag] of html.matchAll(HTML_CSS_SOURCE)) {
        const found =
            script !== undefined
                ? (findInStyleAttributes(scriptTag ?? "") ?? findInScript(script))
                : tag !== undefined
                  ? findInStyleAttributes(tag)
                  : findInCss(sheet ?? "");
        if (found !== undefined)
            throw new HtmlRenderError("invalid_request", `Viewport height unit: ${found}`);
    }
};
