import { open } from "fs/promises";

const CHUNK_BYTES = 64 * 1024;

/** The lines of a file, read piece by piece: stop early and the rest is never read. */
export async function* readLines(path: string): AsyncGenerator<string, void> {
    const file = await open(path);
    try {
        const decoder = new TextDecoder();
        const buffer = new Uint8Array(CHUNK_BYTES);
        /** The pieces of the line that has not ended yet. A line can be megabytes long. */
        let pending: string[] = [];
        for (;;) {
            const { bytesRead } = await file.read(buffer, 0, buffer.length);
            if (bytesRead === 0) break;
            const pieces = decoder
                .decode(buffer.subarray(0, bytesRead), { stream: true })
                .split("\n");
            const last = pieces.pop() ?? "";
            for (const piece of pieces) {
                yield pending.join("") + piece;
                pending = [];
            }
            pending.push(last);
        }
        const rest = pending.join("") + decoder.decode();
        if (rest) yield rest;
    } finally {
        await file.close();
    }
}

export async function readFirstLine(path: string): Promise<string | undefined> {
    for await (const line of readLines(path)) return line;
    return undefined;
}
