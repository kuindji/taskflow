/** Bounded balanced JSON metadata in provider text. */
export function readToolMetadata(output: string | undefined): Record<string, unknown> | null {
    if (!output || output.length > 1024 * 1024) return null;
    const start = output.indexOf("{");
    if (start < 0) return null;
    // Parse the first balanced JSON object, allowing surrounding provider text.
    let depth = 0,
        quoted = false,
        escaped = false;
    for (let i = start; i < output.length; i++) {
        const ch = output[i];
        if (quoted) {
            if (escaped) escaped = false;
            else if (ch === "\\") escaped = true;
            else if (ch === '"') quoted = false;
        } else if (ch === '"') quoted = true;
        else if (ch === "{") depth++;
        else if (ch === "}" && --depth === 0) {
            try {
                const value: unknown = JSON.parse(output.slice(start, i + 1));
                return typeof value === "object" && value !== null && !Array.isArray(value)
                    ? (value as Record<string, unknown>)
                    : null;
            } catch {
                return null;
            }
        }
    }
    return null;
}
