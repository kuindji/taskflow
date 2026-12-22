/** The longest label a tab shows, ellipsis included. */
const TAB_LABEL_MAX = 24;

const JOINER = "\u200D";
/** Accents, variation selectors, skin tones and emoji tags: part of the character before them. */
const EXTENDS_CHARACTER =
    /^(?:[\u0300-\u036F]|[\u20D0-\u20FF]|[\uFE00-\uFE0F]|[\u{1F3FB}-\u{1F3FF}]|[\u{E0020}-\u{E007F}])$/u;
const FLAG_HALF = /^[\u{1F1E6}-\u{1F1FF}]$/u;

/** What a reader sees as one character each. The mobile app's engine may lack `Intl.Segmenter`. */
function visibleCharacters(text: string): string[] {
    if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
        const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
        return Array.from(segmenter.segment(text), ({ segment }) => segment);
    }
    const characters: string[] = [];
    for (const point of text) {
        const previous = characters.at(-1);
        const continues =
            previous !== undefined &&
            (point === JOINER ||
                previous.endsWith(JOINER) ||
                EXTENDS_CHARACTER.test(point) ||
                (FLAG_HALF.test(point) && FLAG_HALF.test(previous)));
        if (continues) characters[characters.length - 1] = previous + point;
        else characters.push(point);
    }
    return characters;
}

/** The label as a tab shows it. */
function shortTabLabel(label: string): string {
    if (label.length <= TAB_LABEL_MAX) return label;
    const characters = visibleCharacters(label);
    if (characters.length <= TAB_LABEL_MAX) return label;
    return `${characters
        .slice(0, TAB_LABEL_MAX - 1)
        .join("")
        .trimEnd()}…`;
}

export { shortTabLabel, TAB_LABEL_MAX };
