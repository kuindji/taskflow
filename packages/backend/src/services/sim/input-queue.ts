import type { SimInputMessage } from "@taskflow/shared";

export interface InputQueue {
    enqueue(msg: SimInputMessage): Promise<void>;
    cancel(): void;
}

interface PendingEntry {
    msg: SimInputMessage;
    resolve: () => void;
    reject: (err: Error) => void;
}

/**
 * Serializes simulator input commands in strict FIFO order while coalescing
 * consecutive queued `touch: move` messages into the latest pointer position.
 * Discrete events (`down`, `up`, `button`, `key`, `text`, `rotate`, `scroll`)
 * are never dropped or reordered past a move.
 */
export function createInputQueue(dispatch: (msg: SimInputMessage) => Promise<void>): InputQueue {
    const queue: PendingEntry[] = [];
    let draining = false;
    let cancelled = false;

    async function drain(): Promise<void> {
        if (draining) return;
        draining = true;
        try {
            while (!cancelled && queue.length > 0) {
                const next = queue.shift();
                if (!next) break;
                try {
                    await dispatch(next.msg);
                    next.resolve();
                } catch (err) {
                    next.reject(err instanceof Error ? err : new Error(String(err)));
                }
            }
        } finally {
            draining = false;
        }
    }

    return {
        enqueue(msg: SimInputMessage): Promise<void> {
            if (cancelled) return Promise.resolve();
            const tail = queue.at(-1);
            if (
                msg.type === "touch" &&
                msg.action === "move" &&
                tail &&
                tail.msg.type === "touch" &&
                tail.msg.action === "move"
            ) {
                // Replace queued move with the fresher position and settle the superseded promise.
                const prevResolve = tail.resolve;
                tail.msg = msg;
                return new Promise<void>((resolve, reject) => {
                    const prevReject = tail.reject;
                    tail.resolve = () => {
                        prevResolve();
                        resolve();
                    };
                    tail.reject = (err) => {
                        prevReject(err);
                        reject(err);
                    };
                });
            }
            return new Promise<void>((resolve, reject) => {
                queue.push({ msg, resolve, reject });
                void drain();
            });
        },
        cancel(): void {
            cancelled = true;
            while (queue.length > 0) {
                const entry = queue.shift();
                entry?.resolve();
            }
        },
    };
}
