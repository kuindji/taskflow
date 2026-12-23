export const REGULAR_WIDTH_MIN = 700;
export const DEFAULT_SIDEBAR_WIDTH = 360;
export const MIN_SIDEBAR_WIDTH = 260;
export const MAX_SIDEBAR_WIDTH = 520;
export const MIN_WORKSPACE_PANE_WIDTH = 380;
export const CHATS_PANEL_WIDTH = 300;

export function isRegularWidth(windowWidth: number): boolean {
    return windowWidth >= REGULAR_WIDTH_MIN;
}

/**
 * Where closed chats open from: a panel in the workspace pane, or, without that pane, the sidebar
 * rows and a chat's menu.
 */
export function chatsEntry(windowWidth: number): "panel" | "rows-and-menu" {
    return isRegularWidth(windowWidth) ? "panel" : "rows-and-menu";
}

/** Whether the chats panel fits next to the chat in a pane this wide, or covers part of it. */
export function chatsPanelMode(paneWidth: number): "beside" | "over" {
    return paneWidth - CHATS_PANEL_WIDTH >= MIN_WORKSPACE_PANE_WIDTH ? "beside" : "over";
}

/** Valid sidebar width bounds for a given split container width, preserving workspace room. */
export function sidebarWidthBounds(availableWidth: number): { min: number; max: number } {
    const safeAvailable = Number.isFinite(availableWidth) ? availableWidth : REGULAR_WIDTH_MIN;
    const maxFromPane = Math.floor(safeAvailable - MIN_WORKSPACE_PANE_WIDTH);
    const max = Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, maxFromPane));
    return { min: MIN_SIDEBAR_WIDTH, max };
}

/** Clamps a desired sidebar width into the valid range for the current split width. */
export function clampSidebarWidth(width: number, availableWidth: number): number {
    const { min, max } = sidebarWidthBounds(availableWidth);
    const candidate = Number.isFinite(width) ? width : DEFAULT_SIDEBAR_WIDTH;
    return Math.round(Math.min(max, Math.max(min, candidate)));
}
