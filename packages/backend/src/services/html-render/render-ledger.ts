// Ported from t3code (MIT): packages/provider-core/src/server/McpProviderSessions.ts at 6e8a3394 (render ledger and input matching).
import { createHash } from "crypto";
import type { SdkHtmlRender } from "@taskflow/shared";
export interface HtmlRenderSource {
    html: string;
    snapshotHash: string;
    path?: string;
    title: string;
    height: number;
}
export interface HtmlRenderTakeQuery {
    reportedRenderId?: string;
    /** A completed call may take the identical page left when an input match took its ID. */
    orIdenticalPage?: boolean;
    input?: unknown;
}
export interface HtmlRenderLedger {
    record(sessionId: string, source: HtmlRenderSource, render: SdkHtmlRender): void;
    take(sessionId: string, query: HtmlRenderTakeQuery): SdkHtmlRender | null;
    forget(sessionId: string): void;
}
type TakenPage = Pick<Entry, "snapshotHash" | "path" | "title" | "height">;
interface Entry {
    hash: string;
    snapshotHash: string;
    tail: string;
    length: number;
    path?: string;
    title: string;
    height: number;
    render: SdkHtmlRender;
}
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export function createHtmlRenderLedger(): HtmlRenderLedger {
    // `taken` keeps, for an ID an input match consumed, the page that match took: a call that
    // later reports that ID gets an identical page left, never a different one.
    const sessions = new Map<string, { entries: Entry[]; taken: Map<string, TakenPage | null> }>();
    return {
        record(s, source, render) {
            let state = sessions.get(s);
            if (!state) {
                state = { entries: [], taken: new Map() };
                sessions.set(s, state);
            }
            if (
                state.taken.has(render.renderId) ||
                state.entries.some((e) => e.render.renderId === render.renderId)
            )
                return;
            state.entries.push({
                hash: hash(source.html),
                snapshotHash: source.snapshotHash,
                // Copy the bounded tail; Bun substrings can retain the full source.
                tail: Buffer.from(source.html.slice(-8000), "utf16le").toString("utf16le"),
                length: source.html.length,
                path: source.path,
                title: source.title,
                height: source.height,
                render,
            });
            if (state.entries.length > 64) state.entries.shift();
        },
        take(s, query) {
            const state = sessions.get(s);
            if (!state) return null;
            let matches: Entry[];
            const byInput = query.reportedRenderId === undefined;
            if (query.reportedRenderId !== undefined) {
                const id = query.reportedRenderId;
                matches = state.entries.filter((e) => e.render.renderId === id);
                const takenBy = state.taken.get(id);
                if (matches.length === 0 && takenBy && query.orIdenticalPage)
                    matches = state.entries.filter(
                        (e) =>
                            e.snapshotHash === takenBy.snapshotHash &&
                            e.path === takenBy.path &&
                            e.title === takenBy.title &&
                            e.height === takenBy.height,
                    );
            } else {
                const input = query.input;
                if (typeof input !== "object" || input === null) return null;
                const { path, html, title, height } = input as Record<string, unknown>;
                if (path != null && html != null) return null;
                const h =
                    typeof height === "string" && height.trim() !== "" ? Number(height) : height;
                const frame = state.entries.filter((e) => e.title === title && e.height === h);
                if (typeof path === "string" && path.length > 0)
                    matches = frame.filter((e) => e.path === path);
                else if (typeof html === "string" && html.length > 0) {
                    const digest = hash(html);
                    const tail = html.startsWith("[Earlier output truncated]\n\n")
                        ? html.slice(28)
                        : undefined;
                    matches = frame.filter(
                        (e) =>
                            e.path === undefined &&
                            (e.hash === digest ||
                                (tail !== undefined &&
                                    tail.length > 0 &&
                                    tail.length < e.length &&
                                    e.tail.endsWith(tail))),
                    );
                } else return null;
            }
            const entry = matches[0];
            if (!entry || matches.some((e) => e.snapshotHash !== entry.snapshotHash)) return null;
            state.entries.splice(state.entries.indexOf(entry), 1);
            const { snapshotHash, path, title, height } = entry;
            state.taken.set(
                entry.render.renderId,
                byInput ? { snapshotHash, path, title, height } : null,
            );
            if (state.taken.size > 256) {
                const oldest = state.taken.keys().next().value;
                if (oldest !== undefined) state.taken.delete(oldest);
            }
            return entry.render;
        },
        forget(s) {
            sessions.delete(s);
        },
    };
}
