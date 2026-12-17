import { normalizePairCode } from "@taskflow/shared";

/** Shows a typed code as `XXXX-XXXX`: upper case, at most 8 characters, the dash after 4. */
export function formatPairCodeInput(input: string): string {
    const code = normalizePairCode(input)
        .replace(/[^0-9A-Z]/g, "")
        .slice(0, 8);
    return code.length > 4 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}
