const MIN_FONT_SIZE = 8;
const MAX_FONT_SIZE = 20;
/** About 53 columns on an iPhone 15 Pro. */
export const DEFAULT_TERMINAL_FONT_SIZE = 12;

export function clampTerminalFontSize(size: number): number {
    if (!Number.isFinite(size)) return DEFAULT_TERMINAL_FONT_SIZE;
    return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(size)));
}

interface TerminalFontSize {
    /** Null until loaded, so no terminal is measured at the wrong size first. */
    get(): number | null;
    subscribe(listener: () => void): () => void;
    /** Reads it once; later calls do nothing. */
    load(): Promise<void>;
    canStep(step: 1 | -1): boolean;
    step(step: 1 | -1): void;
}

/** The text size of all terminals on this device, in points. */
export function createTerminalFontSize(storage: {
    load(): Promise<number>;
    save(size: number): Promise<void>;
}): TerminalFontSize {
    let value: number | null = null;
    const listeners = new Set<() => void>();
    const update = (next: number) => {
        value = next;
        for (const listener of listeners) listener();
    };
    const stepped = (step: 1 | -1) =>
        clampTerminalFontSize((value ?? DEFAULT_TERMINAL_FONT_SIZE) + step);
    return {
        get: () => value,
        subscribe(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        async load() {
            if (value !== null) return;
            const stored = await storage.load().catch(() => DEFAULT_TERMINAL_FONT_SIZE);
            if (value === null) update(stored);
        },
        canStep: (step) => value !== null && stepped(step) !== value,
        step(step) {
            const next = stepped(step);
            if (next === value) return;
            update(next);
            storage.save(next).catch((error: unknown) => {
                console.warn("[taskflow] couldn't save the terminal text size", error);
            });
        },
    };
}
