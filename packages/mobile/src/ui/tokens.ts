export const SPACING = {
    xs: 4,
    sm: 8,
    md: 16,
    lg: 24,
    xl: 32,
    xxl: 48,
} as const;

export const RADIUS = {
    sm: 8,
    md: 18,
    lg: 24,
    pill: 999,
} as const;

export const CONTROL_HEIGHT = {
    sm: 36,
    md: 44,
    lg: 52,
} as const;

/**
 * Unified 44 pt sidebar left rail with non-overlapping touch targets:
 * project chevron owns 0..44, task card uses 32 + 12 = 44, expanded workspace has 0 horizontal pad.
 */
export const SIDEBAR_RAIL = {
    projectInset: 0,
    chevronWidth: 44,
    taskInset: 32,
    taskPadLeft: 12,
    contentX: 44,
} as const;
