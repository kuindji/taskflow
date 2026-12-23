import type { AccountAgentType } from "../types/agent";

/** The agents whose CLI takes a limit, with the lowest one that is of use: Claude's own, and room for Codex to work in. */
export const AUTO_COMPACT_MIN_TOKENS: Record<AccountAgentType, number> = {
    claude: 100_000,
    codex: 50_000,
};
const MAX_TOKENS = 10_000_000;

/** A usable limit in whole tokens, or undefined: the CLI then decides by itself. */
export function normalizeAutoCompactTokens(
    agent: AccountAgentType,
    value: unknown,
): number | undefined {
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
    return Math.min(Math.max(Math.round(value), AUTO_COMPACT_MIN_TOKENS[agent]), MAX_TOKENS);
}

/** Reads `200k`, `1M`, `200000` or `200`; numbers below 1000 are thousands. Null for anything else. */
export function parseAutoCompactTokens(text: string): number | null {
    const match = /^(\d+(?:\.\d+)?)([km]?)$/i.exec(text.replace(/[\s,_]/g, ""));
    if (!match) return null;
    const amount = Number(match[1]);
    const unit = match[2].toLowerCase();
    if (unit === "m") return Math.round(amount * 1_000_000);
    return Math.round(unit === "k" || amount < 1000 ? amount * 1000 : amount);
}

/** The limit as it is typed: `200k`, or every digit when it isn't in whole thousands. */
export function formatAutoCompactTokens(tokens: number | undefined): string {
    if (tokens === undefined) return "";
    return tokens % 1000 === 0 ? `${tokens / 1000}k` : String(tokens);
}
