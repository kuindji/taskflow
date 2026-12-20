import { htmlRenderFailure } from "./errors";
export interface BrowserSlots {
    run<T>(signal: AbortSignal, work: (signal: AbortSignal) => Promise<T>): Promise<T>;
}
export function createBrowserSlots(limit: number): BrowserSlots {
    if (!Number.isInteger(limit) || limit < 1) throw new Error("Invalid browser limit");
    let active = 0;
    const queue: (() => void)[] = [];
    return {
        async run(signal, work) {
            signal.throwIfAborted();
            await new Promise<void>((resolve, reject) => {
                const start = () => {
                    signal.removeEventListener("abort", abort);
                    active++;
                    resolve();
                };
                const abort = () => {
                    const index = queue.indexOf(start);
                    if (index !== -1) queue.splice(index, 1);
                    reject(htmlRenderFailure(signal.reason));
                };
                if (active < limit) start();
                else {
                    queue.push(start);
                    signal.addEventListener("abort", abort, { once: true });
                }
            });
            try {
                signal.throwIfAborted();
                return await work(signal);
            } finally {
                active--;
                queue.shift()?.();
            }
        },
    };
}
