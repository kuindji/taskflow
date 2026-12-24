import { shell } from "electron";

const EXTERNAL_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

/** Hands a web or mail link to the system's default app; other URLs are ignored. */
export async function openExternalUrl(url: string): Promise<void> {
    if (!URL.canParse(url) || !EXTERNAL_PROTOCOLS.has(new URL(url).protocol)) return;
    await shell.openExternal(url);
}
