// Ported from t3code (MIT): packages/shared/src/htmlRender.ts at 6e8a3394 (shared page contracts and helpers).
export const HTML_RENDER_MCP_SERVER = "taskflow";
export const HTML_RENDER_TOOL_NAME = "html_render";
export const HTML_PREVIEW_TOOL_NAME = "html_preview";
export const HTML_RENDER_MIN_HEIGHT = 80;
export const HTML_RENDER_MAX_HEIGHT = 2000;
export const HTML_RENDER_MAX_FIT_HEIGHT = 20_000;
export const HTML_RENDER_MAX_TITLE_LENGTH = 200;
export const HTML_RENDER_MAX_INLINE_CHARS = 512_000;
export const HTML_RENDER_MAX_PAGE_BYTES = 25 * 1024 * 1024;
export const HTML_RENDER_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const HTML_RENDER_MEASURE_WIDTHS = [320, 375, 430, 520, 640, 728, 860, 1000, 1144] as const;
export const HTML_RENDER_COLUMN_WIDTH = 728;
export const HTML_RENDER_MAX_MEASURED_HEIGHTS = 24;
export const HTML_PREVIEW_MIN_WIDTH = 240;
export const HTML_PREVIEW_MAX_WIDTH = 1600;
export const HTML_RENDER_FULLSCREEN_PARAM = "fullscreen";
export const HTML_RENDER_PAGE_CSP =
    "sandbox allow-scripts allow-forms allow-popups allow-downloads; default-src https: data: blob: 'unsafe-inline' 'unsafe-eval'; form-action https:";
export const HTML_RENDER_THEME_GUIDE = [
    "Use theme CSS variables on :root, not fixed colors:",
    "--background, --foreground, --muted, --card, --popover, --secondary, --border, --ring, --primary, --accent, --destructive, --warning, --success, --info, --code-background",
    "(most have a matching -foreground; accent, destructive, and warning also have -surface),",
    "--chart-1 to --chart-6, --radius, --font-sans, --font-mono.",
    "The base sheet sets background, text, and font.",
].join(" ");

export const HTML_RENDER_LAYOUT_GUIDE = [
    `Frame width is reply width (${HTML_RENDER_COLUMN_WIDTH}px desktop, ~360px phones), on the thread background.`,
    "Leave html, body, and the outer element with no background color, no outer card, border, banner title, or side padding. This wins over any rule that sets a page background.",
    "Taskflow adds an overridable 8px html gutter for selection rings and shadows. Use fluid widths; wrap wide tables in overflow-x:auto divs.",
    "A box that needs its own background gets 16px padding and var(--radius) corners. Give charts fixed pixel heights.",
    "Let content set height; vh or height:100% on html/body is rejected or loops.",
].join(" ");

export const HOST_CONTEXT_CHANGED_METHOD = "ui/notifications/host-context-changed";
export const OPEN_LINK_METHOD = "ui/open-link";
export const SIZE_CHANGED_METHOD = "ui/notifications/size-changed";
export const KEY_DOWN_METHOD = "taskflow/notifications/keydown";
export const OPEN_IMAGE_METHOD = "taskflow/notifications/open-image";
export const PAGE_READY_METHOD = "taskflow/notifications/ready";
export const PAGE_UNLOAD_METHOD = "taskflow/notifications/unload";
export const THEME_FRAGMENT_KEY = "theme";
export const CONTAIN_SCROLL_FRAGMENT_KEY = "contain-scroll";
