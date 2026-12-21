/**
 * Returns true when `text` starts with a slash command (e.g. `/compact`, `/clear`),
 * and false for plain prompts or absolute file paths (e.g. `/Users/foo/file.ts` or `/`).
 * Shared across UI, SdkSessionManager, and SDK drivers so queue/steer eligibility agrees everywhere.
 */
export function isSdkSlashCommandPrompt(text: string): boolean {
    const trimmed = text.trimStart();
    if (!trimmed.startsWith("/")) return false;
    const firstToken = trimmed.slice(1).split(/\s+/)[0] ?? "";
    return firstToken.length > 0 && !firstToken.includes("/");
}
