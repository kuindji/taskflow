import { ok as assert } from "assert";
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, existsSync, mkdirSync, writeFileSync } from "fs";
import { rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { MEDIA_LIMITS } from "@taskflow/shared";
import { createMediaStore } from "../media-store";
import { createHtmlPreviewImages } from "../html-preview-images";
import { createToolImageSink, toolOutputImageLookup, toolImageDigest } from "../tool-images";
const dirs: string[] = [];
afterEach(async () => {
    for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
async function fixture() {
    const dir = mkdtempSync(join(tmpdir(), "preview-images-"));
    dirs.push(dir);
    const store = createMediaStore(dir, "main");
    await store.init();
    let now = 0;
    const previews = createHtmlPreviewImages(store, () => now);
    const bytes = Buffer.from("89504e470d0a1a0a0000000000000000", "hex");
    return {
        dir,
        store,
        previews,
        bytes,
        advance: () => {
            now += 300001;
        },
    };
}
test("session-bound opaque claims adopt exact PNG once without double reservation", async () => {
    const { store, previews, bytes } = await fixture();
    const id = previews.stage("s", bytes);
    assert(id);
    expect(id).toMatch(/^[a-f0-9-]{36}$/);
    expect(
        createToolImageSink(store, "other", previews).claimHtmlPreviewImage?.("i", id),
    ).toBeNull();
    const sink = createToolImageSink(store, "s", previews);
    const claim = sink.claimHtmlPreviewImage?.("i", id);
    expect(claim).toEqual({
        image: { index: 0, mimeType: "image/png", sizeBytes: bytes.length },
        digest: toolImageDigest(bytes.toString("base64")),
    });
    expect(sink.claimHtmlPreviewImage?.("j", id)).toBeNull();
    const entry = await toolOutputImageLookup(store)("s", "i", 0);
    assert(entry);
    expect(readFileSync(store.path("s", "tool", entry.name))).toEqual(bytes);
    expect(existsSync(store.path("s", "pending", `preview-${id}.png`))).toBe(false);
    const budget = store.reserve("s", MEDIA_LIMITS.storeBudgetBytes - bytes.length);
    expect(budget).not.toBeNull();
    budget?.release();
    previews.dispose();
});
test("expiry, eviction, forget and disposal delete files and release committed bytes", async () => {
    const { store, previews, bytes, advance } = await fixture();
    const first = previews.stage("s", bytes);
    assert(first);
    for (let i = 0; i < 64; i++) previews.stage("s", bytes);
    expect(existsSync(store.path("s", "pending", `preview-${first}.png`))).toBe(false);
    advance();
    previews.sweep();
    expect(
        createToolImageSink(store, "s", previews).claimHtmlPreviewImage?.("i", first),
    ).toBeNull();
    previews.stage("s", bytes);
    previews.forget("s");
    previews.stage("s", bytes);
    previews.dispose();
    expect(previews.stage("s", bytes)).toBeNull();
    const budget = store.reserve("s", MEDIA_LIMITS.storeBudgetBytes);
    expect(budget).not.toBeNull();
    budget?.release();
});
test("fencing and move failure consume no readable orphan and return all accounting", async () => {
    const { store, previews, bytes } = await fixture();
    const id = previews.stage("s", bytes);
    assert(id);
    mkdirSync(store.path("s", "tool", "placeholder.png"), { recursive: true });
    // A file in place of the tool directory forces the adoption's mkdir/rename to fail.
    await rm(join(store.sessionDir("s"), "tool"), { recursive: true });
    writeFileSync(join(store.sessionDir("s"), "tool"), "blocked");
    expect(createToolImageSink(store, "s", previews).claimHtmlPreviewImage?.("i", id)).toBeNull();
    expect(existsSync(store.path("s", "pending", `preview-${id}.png`))).toBe(false);
    const budget = store.reserve("s", MEDIA_LIMITS.storeBudgetBytes);
    expect(budget).not.toBeNull();
    budget?.release();
    const other = previews.stage("t", bytes);
    assert(other);
    store.fence("t");
    expect(
        createToolImageSink(store, "t", previews).claimHtmlPreviewImage?.("i", other),
    ).toBeNull();
    expect(previews.stage("t", bytes)).toBeNull();
    previews.dispose();
});
test("startup removes recognizable unclaimed previews before rebuilding ledger", async () => {
    const { dir, store, previews, bytes } = await fixture();
    const id = previews.stage("s", bytes);
    assert(id);
    const restarted = createMediaStore(dir, "main");
    await restarted.init();
    expect(existsSync(store.path("s", "pending", `preview-${id}.png`))).toBe(false);
    const budget = restarted.reserve("s", MEDIA_LIMITS.storeBudgetBytes);
    expect(budget).not.toBeNull();
    budget?.release();
    previews.dispose();
});
test("full budgets refuse staging; committed adoption does not reserve again and fences abort guards", async () => {
    const { store, bytes, previews } = await fixture();
    const id = previews.stage("s", bytes);
    assert(id);
    const rest = store.reserve("s", MEDIA_LIMITS.storeBudgetBytes - bytes.length);
    assert(rest);
    expect(previews.stage("s", bytes)).toBeNull();
    expect(
        createToolImageSink(store, "s", previews).claimHtmlPreviewImage?.("item", id)?.image
            .sizeBytes,
    ).toBe(bytes.length);
    rest.release();
    const writer = store.openCommittedWriter("s");
    assert(writer);
    let removed = false;
    const removal = store.remove("s").then(() => {
        removed = true;
    });
    expect(writer.signal.aborted).toBe(true);
    await Promise.resolve();
    expect(removed).toBe(false);
    writer.close();
    writer.close();
    await removal;
    expect(removed).toBe(true);
    previews.dispose();
});
test("fence during staged write and during adoption clears output and accounting", async () => {
    const { store, bytes } = await fixture();
    const staging = createHtmlPreviewImages({
        ...store,
        reserve(session, size) {
            const reservation = store.reserve(session, size);
            return (
                reservation && {
                    ...reservation,
                    commit() {
                        store.fence(session);
                        return reservation.commit();
                    },
                }
            );
        },
    });
    expect(staging.stage("s", bytes)).toBeNull();
    staging.dispose();
    const adopting = createHtmlPreviewImages({
        ...store,
        openCommittedWriter(session) {
            const writer = store.openCommittedWriter(session);
            store.fence(session);
            return writer;
        },
    });
    const id = adopting.stage("t", bytes);
    assert(id);
    expect(
        createToolImageSink(store, "t", adopting).claimHtmlPreviewImage?.("item", id),
    ).toBeNull();
    expect(existsSync(store.path("t", "pending", `preview-${id}.png`))).toBe(false);
    expect(await toolOutputImageLookup(store)("t", "item", 0)).toBeNull();
    adopting.dispose();
});

test("inline PNG adopts staged ownership at quota and mismatched digest leaves it claimable", async () => {
    const { store, previews, bytes } = await fixture();
    const id = previews.stage("s", bytes);
    assert(id);
    const rest = store.reserve("s", MEDIA_LIMITS.storeBudgetBytes - bytes.length);
    assert(rest);
    try {
        const sink = createToolImageSink(store, "s", previews);
        const encoded = bytes.toString("base64");
        const mismatch = Buffer.from(bytes);
        mismatch[mismatch.length - 1] = 1;
        expect(
            sink.saveToolImage("wrong", 0, mismatch.toString("base64"), "image/png", id),
        ).toBeNull();
        expect(
            sink.saveToolImage("unknown", 0, encoded, "image/png", crypto.randomUUID()),
        ).toBeNull();
        expect(
            createToolImageSink(store, "other", previews).saveToolImage(
                "cross",
                0,
                encoded,
                "image/png",
                id,
            ),
        ).not.toBeNull();
        expect(existsSync(store.path("s", "pending", `preview-${id}.png`))).toBe(true);
        const image = { index: 0, mimeType: "image/png", sizeBytes: bytes.length };
        expect(sink.saveToolImage("item", 0, encoded, "image/png", id)).toEqual(image);
        expect(sink.saveToolImage("item", 0, encoded, "image/png", id)).toEqual(image);
        const entry = await toolOutputImageLookup(store)("s", "item", 0);
        assert(entry);
        expect(readFileSync(store.path("s", "tool", entry.name))).toEqual(bytes);
        expect(existsSync(store.path("s", "pending", `preview-${id}.png`))).toBe(false);
    } finally {
        rest.release();
        previews.dispose();
    }
});

test("inline fallback keeps mismatched previews and only index zero PNG may adopt", async () => {
    const { store, previews, bytes, advance } = await fixture();
    try {
        const id = previews.stage("s", bytes);
        assert(id);
        const sink = createToolImageSink(store, "s", previews);
        const mismatch = Buffer.from(bytes);
        mismatch[mismatch.length - 1] = 1;
        expect(
            sink.saveToolImage("mismatch", 0, mismatch.toString("base64"), "image/png", id),
        ).not.toBeNull();
        expect(
            sink.saveToolImage("index-one", 1, bytes.toString("base64"), "image/png", id),
        ).not.toBeNull();
        expect(sink.claimHtmlPreviewImage?.("correct", id)).not.toBeNull();
        const expired = previews.stage("s", bytes);
        assert(expired);
        advance();
        expect(
            sink.saveToolImage("expired", 0, bytes.toString("base64"), "image/png", expired),
        ).not.toBeNull();
        expect(
            sink.saveToolImage(
                "unknown",
                0,
                bytes.toString("base64"),
                "image/png",
                crypto.randomUUID(),
            ),
        ).not.toBeNull();
    } finally {
        previews.dispose();
    }
});
