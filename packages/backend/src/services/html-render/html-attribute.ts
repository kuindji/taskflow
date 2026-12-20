// Ported from t3code (MIT): apps/server/src/project/ProjectFaviconResolver.ts at 6e8a3394 (HTML attribute decoding).
import { characterEntities } from "character-entities";
import { characterEntitiesLegacy } from "character-entities-legacy";
const HTML_C1_REPLACEMENTS: Readonly<Partial<Record<number, number>>> = {
    0x80: 0x20ac,
    0x82: 0x201a,
    0x83: 0x0192,
    0x84: 0x201e,
    0x85: 0x2026,
    0x86: 0x2020,
    0x87: 0x2021,
    0x88: 0x02c6,
    0x89: 0x2030,
    0x8a: 0x0160,
    0x8b: 0x2039,
    0x8c: 0x0152,
    0x8e: 0x017d,
    0x91: 0x2018,
    0x92: 0x2019,
    0x93: 0x201c,
    0x94: 0x201d,
    0x95: 0x2022,
    0x96: 0x2013,
    0x97: 0x2014,
    0x98: 0x02dc,
    0x99: 0x2122,
    0x9a: 0x0161,
    0x9b: 0x203a,
    0x9c: 0x0153,
    0x9e: 0x017e,
    0x9f: 0x0178,
};

export function decodeHtmlAttribute(
    value: string,
    html: boolean,
    onReference?: (start: number, end: number, decoded: string) => void,
): string {
    const decode = (
        reference: string,
        name?: string,
        terminator?: string,
        decimal?: string,
        hex?: string,
    ): string => {
        if (name !== undefined) {
            // Attribute legacy references require a terminator or a non-alphanumeric boundary.
            const decoded =
                terminator === ";"
                    ? Object.hasOwn(characterEntities, name)
                    : terminator === "" && html && characterEntitiesLegacy.includes(name);
            return decoded ? (characterEntities[name] ?? reference) : reference;
        }
        const codePoint = hex === undefined ? Number(decimal) : Number.parseInt(hex, 16);
        if (codePoint === 0 || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff))
            return "\uFFFD";
        return String.fromCodePoint(HTML_C1_REPLACEMENTS[codePoint] ?? codePoint);
    };
    return value.replace(
        /&(?:([a-z][a-z\d]*)([;=]?)|#(?:(\d+)|x([a-f\d]+));?)/gi,
        (
            reference: string,
            name: string | undefined,
            terminator: string | undefined,
            decimal: string | undefined,
            hex: string | undefined,
            offset: number,
        ) => {
            const decoded = decode(reference, name, terminator, decimal, hex);
            onReference?.(offset, offset + reference.length, decoded);
            return decoded;
        },
    );
}
