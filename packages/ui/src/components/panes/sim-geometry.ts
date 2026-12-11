export interface RectSize {
    width: number;
    height: number;
}

/**
 * Fits `contentW x contentH` inside `containerW x containerH` while preserving
 * aspect ratio. Returns integers >= 1 when inputs are positive, or 0x0 otherwise.
 */
export function fitRect(
    containerW: number,
    containerH: number,
    contentW: number,
    contentH: number,
): RectSize {
    if (containerW <= 0 || containerH <= 0 || contentW <= 0 || contentH <= 0) {
        return { width: 0, height: 0 };
    }
    const scale = Math.min(containerW / contentW, containerH / contentH);
    return {
        width: Math.max(1, Math.floor(contentW * scale)),
        height: Math.max(1, Math.floor(contentH * scale)),
    };
}

function clamp01(value: number): number {
    if (!Number.isFinite(value)) return 0;
    if (value < 0) return 0;
    if (value > 1) return 1;
    return value;
}

/**
 * Maps a DOM pointer position against the fitted canvas CSS bounding rect
 * into normalized [0, 1] x [0, 1] coordinates.
 */
export function clientPointToNormalized(
    clientX: number,
    clientY: number,
    rect: { left: number; top: number; width: number; height: number },
): { x: number; y: number } {
    if (rect.width <= 0 || rect.height <= 0) {
        return { x: 0, y: 0 };
    }
    return {
        x: clamp01((clientX - rect.left) / rect.width),
        y: clamp01((clientY - rect.top) / rect.height),
    };
}

export function simStreamWsUrl(origin: string, tabId: string): string {
    const wsOrigin = origin.replace(/^http:/i, "ws:").replace(/^https:/i, "wss:").replace(/\/+$/, "");
    return `${wsOrigin}/sim/${encodeURIComponent(tabId)}/stream`;
}
