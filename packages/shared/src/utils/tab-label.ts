/** The longest label a tab shows, ellipsis included. */
const TAB_LABEL_MAX = 24;

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** The label as a tab shows it. Counts what a reader sees as one character. */
function shortTabLabel(label: string): string {
    if (label.length <= TAB_LABEL_MAX) return label;
    const characters = Array.from(segmenter.segment(label), ({ segment }) => segment);
    if (characters.length <= TAB_LABEL_MAX) return label;
    return `${characters
        .slice(0, TAB_LABEL_MAX - 1)
        .join("")
        .trimEnd()}…`;
}

export { shortTabLabel, TAB_LABEL_MAX };
