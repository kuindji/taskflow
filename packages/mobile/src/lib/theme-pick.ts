import { bundledThemes, DEFAULT_THEME_ID, type ThemeRecord } from "@taskflow/shared";

function findTheme(id: string, records: readonly ThemeRecord[]): ThemeRecord | undefined {
    return bundledThemes.find((t) => t.id === id) ?? records.find((t) => t.id === id);
}

/**
 * Whether a settings change must fetch THEMES_LIST again: the selected id is unknown here, or
 * a newly selected imported id (the desktop can reuse a deleted import's id for a new import).
 */
export function themeSelectionNeedsFetch(
    previousId: string | undefined,
    themeId: string | undefined,
    records: readonly ThemeRecord[],
): boolean {
    if (themeId === undefined) return false;
    if (needsThemeRefetch(themeId, records)) return true;
    return themeId !== previousId && !bundledThemes.some((t) => t.id === themeId);
}

/** The machine's selected theme: bundled, or one of its imported `records`; else the default. */
export function pickThemeRecord(
    themeId: string | undefined,
    records: readonly ThemeRecord[],
): ThemeRecord {
    const record =
        (themeId !== undefined ? findTheme(themeId, records) : undefined) ??
        bundledThemes.find((t) => t.id === DEFAULT_THEME_ID);
    if (!record) throw new Error(`Taskflow has no theme ${DEFAULT_THEME_ID}`);
    return record;
}

/** A selected id that is neither bundled nor in `records`: just imported on the desktop. */
export function needsThemeRefetch(
    themeId: string | undefined,
    records: readonly ThemeRecord[],
): boolean {
    return themeId !== undefined && findTheme(themeId, records) === undefined;
}
