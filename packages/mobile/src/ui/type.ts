/** BearingKind type scale plus legacy keys retained until Sections 3–5 migrate callers. */
export const TYPE = {
    xs: 12,
    sm: 14,
    md: 16,
    lg: 20,
    xl: 28,
    display: 36,
    // Legacy keys from the initial mobile build (kept until Sections 3–5 migrate callers).
    large: 30,
    title: 20,
    body: 17,
    second: 15,
    caption: 13,
} as const;

export const LINE_HEIGHT = {
    xs: 16,
    sm: 20,
    md: 24,
    lg: 24,
    xl: 32,
    display: 40,
} as const;
