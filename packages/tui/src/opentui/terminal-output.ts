const OSC1_PREFIX = "\x1b]1;";
const MAX_OSC1_BYTES = 8192;

function partialPrefixAtEnd(value: string): string {
    const limit = Math.min(value.length, OSC1_PREFIX.length - 1);
    for (let length = limit; length > 0; length -= 1) {
        const suffix = value.slice(-length);
        if (OSC1_PREFIX.startsWith(suffix)) return suffix;
    }
    return "";
}

/**
 * OpenTUI 0.5.7 logs ignored OSC 1 sequences through the host console. That
 * output bypasses the renderer and corrupts the alternate-screen frame.
 */
class EmbeddedTerminalOutputFilter {
    private prefix = "";
    private discardingOsc1 = false;
    private discardedBytes = 0;
    private sawEscape = false;

    private feedNormalChar(character: string, out: string[]): void {
        const candidate = this.prefix + character;
        if (this.prefix !== "" || character === "\x1b") {
            if (OSC1_PREFIX.startsWith(candidate)) {
                if (candidate === OSC1_PREFIX) {
                    this.prefix = "";
                    this.discardingOsc1 = true;
                    this.discardedBytes = 0;
                    this.sawEscape = false;
                } else {
                    this.prefix = candidate;
                }
                return;
            }

            const partial = partialPrefixAtEnd(candidate);
            if (candidate.length > partial.length) {
                out.push(candidate.slice(0, candidate.length - partial.length));
            }
            this.prefix = partial;
            return;
        }

        out.push(character);
    }

    feed(chunk: string): string {
        if (chunk.length === 0) return "";
        // Fast path: plain text with no escape sequences passes straight through.
        if (!this.discardingOsc1 && this.prefix === "" && !chunk.includes("\x1b")) {
            return chunk;
        }

        const out: string[] = [];
        let i = 0;
        const len = chunk.length;

        while (i < len) {
            if (!this.discardingOsc1 && this.prefix === "") {
                const escIdx = chunk.indexOf("\x1b", i);
                if (escIdx === -1) {
                    out.push(chunk.slice(i));
                    break;
                }
                if (escIdx > i) {
                    out.push(chunk.slice(i, escIdx));
                    i = escIdx;
                }
            }

            const character = chunk[i];
            i += 1;

            if (this.discardingOsc1) {
                if (
                    character === "\x07" ||
                    character === "\x18" ||
                    character === "\x1a" ||
                    (this.sawEscape && character === "\\")
                ) {
                    this.discardingOsc1 = false;
                    this.discardedBytes = 0;
                    this.sawEscape = false;
                    continue;
                }
                if (this.sawEscape) {
                    // ESC followed by something other than `\` aborts the OSC 1
                    // and starts a new escape sequence: pass both characters on.
                    this.discardingOsc1 = false;
                    this.discardedBytes = 0;
                    this.sawEscape = false;
                    this.feedNormalChar("\x1b", out);
                    this.feedNormalChar(character, out);
                    continue;
                }
                if (character === "\x1b") {
                    this.sawEscape = true;
                    continue;
                }
                this.discardedBytes += 1;
                if (this.discardedBytes >= MAX_OSC1_BYTES) {
                    this.discardingOsc1 = false;
                    this.discardedBytes = 0;
                    this.sawEscape = false;
                }
                continue;
            }

            this.feedNormalChar(character, out);
        }

        return out.join("");
    }

    reset(): void {
        this.prefix = "";
        this.discardingOsc1 = false;
        this.discardedBytes = 0;
        this.sawEscape = false;
    }
}

export { EmbeddedTerminalOutputFilter };
