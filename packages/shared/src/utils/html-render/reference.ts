// Ported from t3code (MIT): packages/shared/src/htmlRender.ts at 6e8a3394 (shared page contracts and helpers).
import type { SdkHtmlRender } from "../../types/html-render";
import {
    HTML_RENDER_MIN_HEIGHT,
    HTML_RENDER_MAX_HEIGHT,
    HTML_RENDER_MAX_FIT_HEIGHT,
    HTML_RENDER_MAX_TITLE_LENGTH,
    HTML_RENDER_MAX_MEASURED_HEIGHTS,
    HTML_RENDER_COLUMN_WIDTH,
    HTML_RENDER_TOOL_NAME,
    HTML_PREVIEW_TOOL_NAME,
    HTML_RENDER_MCP_SERVER,
} from "./constants";
function readMeasuredHeights(value: unknown) {
    if (
        !Array.isArray(value) ||
        value.length === 0 ||
        value.length > HTML_RENDER_MAX_MEASURED_HEIGHTS
    ) {
        return undefined;
    }
    const heights = value.flatMap((entry) =>
        Array.isArray(entry) &&
        entry.length === 2 &&
        Number.isInteger(entry[0]) &&
        entry[0] >= 1 &&
        entry[0] <= 10_000 &&
        typeof entry[1] === "number" &&
        Number.isFinite(entry[1])
            ? [[entry[0] as number, clampHtmlRenderHeight(entry[1])] as [number, number]]
            : [],
    );
    return heights.length === value.length
        ? [...heights].sort((left, right) => left[0] - right[0])
        : undefined;
}

export function readHtmlRenderReference(value: unknown): SdkHtmlRender | null {
    if (typeof value !== "object" || value === null) return null;
    const { renderId, title, height, heights } = value as Record<string, unknown>;
    if (
        typeof renderId !== "string" ||
        !/^[a-z0-9-]{1,64}$/.test(renderId) ||
        typeof title !== "string" ||
        typeof height !== "number" ||
        !Number.isFinite(height)
    ) {
        return null;
    }
    const measured = readMeasuredHeights(heights);
    return {
        renderId,
        title: title.trim().slice(0, HTML_RENDER_MAX_TITLE_LENGTH) || "HTML",
        height: clampHtmlRenderHeight(height),
        ...(measured === undefined ? {} : { heights: measured }),
    };
}

// Use the taller neighboring measurement because breakpoints can select either height.
function measuredHeight(heights: NonNullable<SdkHtmlRender["heights"]>, width: number) {
    const above = heights.findIndex(([measuredWidth]) => measuredWidth >= width);
    if (above === -1) return heights[heights.length - 1][1];
    const low = heights[above][0] === width ? above : Math.max(0, above - 1);
    return Math.max(heights[low][1], heights[above][1]);
}

/**
 * A page even a few pixels taller than its frame scrolls inside it and takes
 * the reader's scroll, so the frame fits the page. A client that measured the
 * live page passes `contentHeight`, which wins over the agent's height: client
 * fonts often wrap the page taller than the server or agent measured it.
 */
export function htmlRenderFrameHeight(
    reference: SdkHtmlRender,
    width: number,
    contentHeight?: number,
) {
    if (contentHeight !== undefined) return fitHtmlRenderHeight(contentHeight);
    const heights = reference.heights;
    if (heights === undefined || heights.length === 0) {
        return clampHtmlRenderHeight(reference.height);
    }
    const cap =
        measuredHeight(heights, HTML_RENDER_COLUMN_WIDTH) > reference.height
            ? reference.height
            : HTML_RENDER_MAX_HEIGHT;
    return clampHtmlRenderHeight(Math.min(cap, measuredHeight(heights, width)));
}

const fitHtmlRenderHeight = (contentHeight: number) =>
    Math.min(
        HTML_RENDER_MAX_FIT_HEIGHT,
        Math.max(HTML_RENDER_MIN_HEIGHT, Math.ceil(contentHeight)),
    );

export function clampHtmlRenderHeight(height: number): number {
    return Math.min(HTML_RENDER_MAX_HEIGHT, Math.max(HTML_RENDER_MIN_HEIGHT, Math.round(height)));
}

export function createHtmlRenderHeightFollower() {
    let previous: number | undefined;
    let direction = 0;
    let flips: number[] = [];
    let held: number | undefined;
    return (reported: number, now: number): number => {
        if (held !== undefined) return held;
        // Flips count as the frame shows them, so a page past the fit cap is never held.
        const height = fitHtmlRenderHeight(reported);
        const next = previous === undefined ? 0 : Math.sign(height - previous);
        if (next !== 0 && next === -direction) {
            flips = [...flips.filter((at) => now - at < 1000), now];
            if (flips.length >= 4) held = Math.max(height, previous ?? height);
        }
        if (next !== 0) direction = next;
        previous = height;
        return held ?? height;
    };
}

function isToolName(toolName: string, name: string): boolean {
    return [
        name,
        `mcp__${HTML_RENDER_MCP_SERVER}__${name}`,
        `${HTML_RENDER_MCP_SERVER}/${name}`,
        `${HTML_RENDER_MCP_SERVER}_${name}`,
        `${HTML_RENDER_MCP_SERVER}.${name}`,
    ].includes(toolName);
}
export function isHtmlRenderToolName(toolName: string): boolean {
    return isToolName(toolName, HTML_RENDER_TOOL_NAME);
}
export function isHtmlPreviewToolName(toolName: string): boolean {
    return isToolName(toolName, HTML_PREVIEW_TOOL_NAME);
}
