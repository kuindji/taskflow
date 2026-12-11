import type { SdkItemDeltaField } from "@taskflow/shared";

export const MAX_DELTA_CHUNK_BYTES = 64 * 1024;
const DEFAULT_COALESCE_WINDOW_MS = 40;

export interface CoalescedDelta {
    turnId: string;
    itemId: string;
    field: SdkItemDeltaField;
    delta: string;
}

/** Exact UTF-8 byte count emitted by `JSON.stringify` for a single Unicode code point (excluding outer quotes). */
export function jsonEscapedCodePointBytes(codePoint: number): number {
    if (codePoint === 0x22 || codePoint === 0x5c) return 2; // \" \\
    if (
        codePoint === 0x08 ||
        codePoint === 0x09 ||
        codePoint === 0x0a ||
        codePoint === 0x0c ||
        codePoint === 0x0d
    ) {
        return 2; // \b \t \n \f \r
    }
    if (codePoint < 0x20) return 6; // \u00xx
    if (codePoint <= 0x7f) return 1;
    if (codePoint <= 0x7ff) return 2;
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) return 6; // lone surrogate -> \udxxx
    if (codePoint <= 0xffff) return 3;
    return 4;
}

/**
 * Split a string into chunks where EVERY chunk's serialized JSON string
 * (`Buffer.byteLength(JSON.stringify(chunk), "utf-8")`) and raw UTF-8 byte length
 * are at most `maxBytes`, without splitting multi-byte characters or surrogate pairs.
 */
export function splitUtf8Chunks(value: string, maxBytes: number): string[] {
    if (value.length === 0) return [];
    // Account for the 2 surrounding JSON quote bytes.
    const innerBudget = Math.max(6, maxBytes - 2);
    if (maxBytes <= 0 || Buffer.byteLength(JSON.stringify(value), "utf-8") <= maxBytes) {
        return [value];
    }

    const chunks: string[] = [];
    let start = 0;
    let currentJsonBytes = 0;

    for (let i = 0; i < value.length;) {
        const codePoint = value.codePointAt(i);
        if (codePoint === undefined) break;
        const charLen = codePoint > 0xffff ? 2 : 1;
        const charJsonBytes = jsonEscapedCodePointBytes(codePoint);

        if (currentJsonBytes + charJsonBytes > innerBudget && i > start) {
            chunks.push(value.slice(start, i));
            start = i;
            currentJsonBytes = 0;
        }
        currentJsonBytes += charJsonBytes;
        i += charLen;
    }

    if (start < value.length) {
        chunks.push(value.slice(start));
    }

    return chunks;
}

export class TextDeltaCoalescer {
    private readonly windowMs: number;
    private readonly maxChunkBytes: number;
    private readonly onEmit: (delta: CoalescedDelta) => void;
    private readonly pending = new Map<string, CoalescedDelta>();
    private timer: ReturnType<typeof setTimeout> | null = null;

    constructor(
        onEmit: (delta: CoalescedDelta) => void,
        opts?: { windowMs?: number; maxChunkBytes?: number },
    ) {
        this.onEmit = onEmit;
        this.windowMs = opts?.windowMs ?? DEFAULT_COALESCE_WINDOW_MS;
        this.maxChunkBytes = opts?.maxChunkBytes ?? MAX_DELTA_CHUNK_BYTES;
    }

    push(turnId: string, itemId: string, field: SdkItemDeltaField, delta: string): void {
        if (!delta) return;
        const key = `${itemId}::${field}`;
        const existing = this.pending.get(key);
        if (existing) {
            if (existing.turnId !== turnId) {
                this.flush();
                this.pending.set(key, { turnId, itemId, field, delta });
            } else {
                existing.delta += delta;
            }
        } else {
            this.pending.set(key, { turnId, itemId, field, delta });
        }

        if (!this.timer) {
            this.timer = setTimeout(() => {
                this.timer = null;
                this.flush();
            }, this.windowMs);
        }
    }

    flush(): void {
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        if (this.pending.size === 0) return;

        const batch = [...this.pending.values()];
        this.pending.clear();

        for (const entry of batch) {
            const chunks = splitUtf8Chunks(entry.delta, this.maxChunkBytes);
            for (const chunk of chunks) {
                this.onEmit({
                    turnId: entry.turnId,
                    itemId: entry.itemId,
                    field: entry.field,
                    delta: chunk,
                });
            }
        }
    }

    dispose(): void {
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        this.pending.clear();
    }
}
