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
 * a project block starts 6 pt in with a 38 pt chevron column, a task card uses 32 + 12, and the
 * expanded workspace has no horizontal padding of its own.
 */
export const SIDEBAR_RAIL = {
    /** Gap between a selected block and the sidebar's edges. */
    blockInset: 6,
    chevronWidth: 38,
    taskInset: 32,
    taskPadLeft: 12,
    contentX: 44,
} as const;
