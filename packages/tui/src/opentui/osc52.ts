const OSC52_PREFIX = "\x1b]52;";
const MAX_OSC52_SEQUENCE_BYTES = 1024 * 1024;

type Osc52Target = "clipboard" | "primary" | "select";

interface Osc52Sink {
    copy(text: string, target: Osc52Target): void;
    clear(target: Osc52Target): void;
}

function targetFor(value: string): Osc52Target | null {
    if (value === "c") return "clipboard";
    if (value === "p") return "primary";
    if (value === "s") return "select";
    return null;
}

function decodeBase64(value: string): string | null {
    if (value.length === 0) return "";
    if (value.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return null;
    const firstPadding = value.indexOf("=");
    if (firstPadding >= 0 && firstPadding < value.length - 2) return null;
    try {
        const padded = value.padEnd(Math.ceil(value.length / 4) * 4, "=");
        const bytes = Buffer.from(padded, "base64");
        if (bytes.toString("base64").replace(/=+$/, "") !== value.replace(/=+$/, "")) return null;
        return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
        return null;
    }
}

function partialPrefixAtEnd(value: string, start = 0): string {
    const limit = Math.min(value.length - start, OSC52_PREFIX.length - 1);
    for (let length = limit; length > 0; length -= 1) {
        const suffix = value.slice(value.length - length);
        if (OSC52_PREFIX.startsWith(suffix)) return suffix;
    }
    return "";
}

class Osc52Scanner {
    private prefixTail = "";
    private inSequence = false;
    private bodyChunks: string[] = [];
    private bodyLength = 0;
    private pendingEsc = false;

    constructor(private readonly sink: Osc52Sink) {}

    feed(chunk: string): void {
        if (chunk.length === 0) return;

        let data = chunk;
        let cursor = 0;

        if (!this.inSequence && this.prefixTail.length > 0) {
            data = this.prefixTail + chunk;
            this.prefixTail = "";
        }

        while (cursor < data.length) {
            if (!this.inSequence) {
                const start = data.indexOf(OSC52_PREFIX, cursor);
                if (start < 0) {
                    this.prefixTail = partialPrefixAtEnd(data, cursor);
                    return;
                }
                this.inSequence = true;
                this.bodyChunks = [];
                this.bodyLength = 0;
                this.pendingEsc = false;
                cursor = start + OSC52_PREFIX.length;
                continue;
            }

            if (this.pendingEsc) {
                this.pendingEsc = false;
                if (data.charCodeAt(cursor) === 0x5c) {
                    const totalBytes = OSC52_PREFIX.length + this.bodyLength + 2;
                    const body =
                        totalBytes <= MAX_OSC52_SEQUENCE_BYTES ? this.bodyChunks.join("") : null;
                    this.clearSequence();
                    if (body !== null) this.handle(body);
                    cursor += 1;
                    continue;
                }
                this.bodyChunks.push("\x1b");
                this.bodyLength += 1;
            }

            const bel = data.indexOf("\x07", cursor);
            const st = data.indexOf("\x1b\\", cursor);
            const terminator = bel < 0 ? st : st < 0 ? bel : Math.min(bel, st);
            if (terminator < 0) {
                const endsWithEsc = data.charCodeAt(data.length - 1) === 0x1b;
                const segmentEnd = endsWithEsc ? data.length - 1 : data.length;
                const addedLength = segmentEnd - cursor;
                const totalBytes =
                    OSC52_PREFIX.length + this.bodyLength + addedLength + (endsWithEsc ? 1 : 0);
                if (totalBytes <= MAX_OSC52_SEQUENCE_BYTES) {
                    if (addedLength > 0) {
                        this.bodyChunks.push(
                            cursor === 0 && segmentEnd === data.length
                                ? data
                                : data.slice(cursor, segmentEnd),
                        );
                        this.bodyLength += addedLength;
                    }
                    this.pendingEsc = endsWithEsc;
                    return;
                }
                this.clearSequence();
                continue;
            }

            const terminatorLength = terminator === st ? 2 : 1;
            const segmentLength = terminator - cursor;
            const totalBytes =
                OSC52_PREFIX.length + this.bodyLength + segmentLength + terminatorLength;
            if (totalBytes <= MAX_OSC52_SEQUENCE_BYTES) {
                if (segmentLength > 0) {
                    this.bodyChunks.push(data.slice(cursor, terminator));
                }
                const body = this.bodyChunks.join("");
                this.clearSequence();
                this.handle(body);
            } else {
                this.clearSequence();
            }
            cursor = terminator + terminatorLength;
        }
    }

    reset(): void {
        this.prefixTail = "";
        this.clearSequence();
    }

    private clearSequence(): void {
        this.inSequence = false;
        this.bodyChunks = [];
        this.bodyLength = 0;
        this.pendingEsc = false;
    }

    private handle(body: string): void {
        const separator = body.indexOf(";");
        if (separator < 0) return;
        const target = targetFor(body.slice(0, separator));
        if (!target) return;
        const payload = body.slice(separator + 1);
        if (payload === "?") return;
        if (payload === "") {
            this.sink.clear(target);
            return;
        }
        const decoded = decodeBase64(payload);
        if (decoded !== null) this.sink.copy(decoded, target);
    }
}

export { MAX_OSC52_SEQUENCE_BYTES, Osc52Scanner };
export type { Osc52Sink, Osc52Target };
