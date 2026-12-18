/**
 * Bitmaps of sanitised SVGs for the native pager, which can't draw SVG itself unless the
 * thumbnail is on screen. react-native-svg draws only from a mounted `Svg` view, so jobs queue
 * here and a hidden `SvgRasteriserHost` draws them one at a time.
 */

/** A sanitised SVG (with a `viewBox`) and the size it draws at. */
interface SvgDrawing {
    xml: string;
    width: number;
    height: number;
}

/** What the host draws: the SVG at `width`×`height` points. */
export interface RasterJob extends SvgDrawing {
    id: number;
}

/** A file kept until `release` (idempotent). */
interface LeasedFile {
    uri: string;
    release(): void;
}

export interface SvgRasteriserDeps {
    /** Reads and sanitises the SVG; rejects when it is unreadable. */
    readSvg(uri: string): Promise<SvgDrawing>;
    /** Device pixels per point. */
    pixelRatio(): number;
    /** Writes a base64 PNG to a new file and returns its `file://` URI. */
    writePng(base64: string): Promise<string>;
    deleteFile(uri: string): void;
    /** Calls `fire` after `ms`; returns a cancel. */
    startTimer(ms: number, fire: () => void): () => void;
}

interface SvgRasteriser {
    /** A PNG of the SVG at `svgUri`, its long side ≤ `maxPixel` pixels, deleted on `release`. */
    rasterise(svgUri: string, maxPixel: number): Promise<LeasedFile>;
    /** For the host: the job to draw now. */
    current(): RasterJob | null;
    subscribe(listener: () => void): () => void;
    /** For the host: the job's base64 PNG, or null when it could not be drawn. */
    complete(id: number, base64: string | null): void;
}

/** Past this, a job no host drew fails (no host mounted, or drawing stuck). */
const RASTER_TIMEOUT_MS = 10_000;

/** The size in points whose drawing has its long side at `maxPixel` device pixels. */
export function rasterBox(
    size: { width: number; height: number },
    maxPixel: number,
    pixelRatio: number,
): { width: number; height: number } | null {
    const { width, height } = size;
    if (!(width > 0 && height > 0 && pixelRatio > 0)) return null;
    const scale = maxPixel / pixelRatio / Math.max(width, height);
    return {
        width: Math.max(1, Math.floor(width * scale)),
        height: Math.max(1, Math.floor(height * scale)),
    };
}

interface Pending {
    job: RasterJob;
    resolve(base64: string): void;
    reject(error: Error): void;
}

export function createSvgRasteriser(deps: SvgRasteriserDeps): SvgRasteriser {
    const queue: Pending[] = [];
    const listeners = new Set<() => void>();
    let cancelTimer: (() => void) | null = null;
    let nextId = 0;

    function notify(): void {
        for (const listener of listeners) listener();
    }

    function startHead(): void {
        const head = queue[0];
        if (head === undefined) return;
        cancelTimer = deps.startTimer(RASTER_TIMEOUT_MS, () => finish(head.job.id, null));
    }

    function finish(id: number, base64: string | null): void {
        const head = queue[0];
        if (head === undefined || head.job.id !== id) return;
        cancelTimer?.();
        cancelTimer = null;
        queue.shift();
        if (base64) head.resolve(base64);
        else head.reject(new Error("The SVG could not be drawn."));
        startHead();
        notify();
    }

    function draw(job: RasterJob): Promise<string> {
        return new Promise((resolve, reject) => {
            queue.push({ job, resolve, reject });
            if (queue.length > 1) return;
            startHead();
            notify();
        });
    }

    return {
        async rasterise(svgUri, maxPixel) {
            const drawing = await deps.readSvg(svgUri);
            const box = rasterBox(drawing, maxPixel, deps.pixelRatio());
            if (box === null) throw new Error("The SVG has no size.");
            const base64 = await draw({ id: ++nextId, xml: drawing.xml, ...box });
            const uri = await deps.writePng(base64);
            let released = false;
            return {
                uri,
                release() {
                    if (released) return;
                    released = true;
                    deps.deleteFile(uri);
                },
            };
        },
        current: () => queue[0]?.job ?? null,
        subscribe(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        complete: finish,
    };
}
