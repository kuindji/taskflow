import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync } from "fs";
import { mkdir, readdir, rm, stat, truncate, utimes, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { MEDIA_LIMITS } from "@taskflow/shared";
import { createMediaStore, type MediaStore } from "../media-store";

const SESSION_BUDGET = MEDIA_LIMITS.storeBudgetBytes;

async function exists(path: string): Promise<boolean> {
    try {
        await stat(path);
        return true;
    } catch {
        return false;
    }
}

describe("createMediaStore", () => {
    let dataDir: string;
    let store: MediaStore;

    beforeEach(async () => {
        dataDir = realpathSync(mkdtempSync(join(tmpdir(), "taskflow-media-store-")));
        store = createMediaStore(dataDir, "main");
        await store.init();
    });

    afterEach(async () => {
        await rm(dataDir, { recursive: true, force: true });
    });

    /** A sparse file: its size counts against the budget without using disk. */
    async function seedFile(
        sessionId: string,
        area: "tool" | "att" | "pending",
        name: string,
        size: number,
    ) {
        const path = store.path(sessionId, area, name);
        await mkdir(join(store.sessionDir(sessionId), area), { recursive: true });
        await writeFile(path, "");
        await truncate(path, size);
        return path;
    }

    test("HTML area accepts .html and refuses .htm", () => {
        const htmlStore = createMediaStore(dataDir, "html-name-test");
        expect(htmlStore.path("s", "html", "abc-1.html")).toEndWith("/html/abc-1.html");
        expect(() => htmlStore.path("s", "html", "x.htm")).toThrow();
    });

    test("root is <dataDir>/sdk-media/<instanceId>, private, and canonical", async () => {
        expect(store.root).toBe(join(dataDir, "sdk-media", "main"));
        if (process.platform !== "win32") {
            expect((await stat(store.root)).mode & 0o777).toBe(0o700);
        }
        expect(store.sessionDir("s-1")).toBe(join(store.root, "s-1"));
        expect(store.path("s-1", "tool", "img-1.png")).toBe(
            join(store.root, "s-1", "tool", "img-1.png"),
        );
    });

    test("rejects session ids and names that are not server-generated", () => {
        for (const bad of ["../x", "a/b", "a.b", "", "x".repeat(129), "a\\b", "a b"]) {
            expect(() => store.sessionDir(bad)).toThrow();
            expect(() => store.path(bad, "tool", "a.png")).toThrow();
        }
        for (const bad of ["../x.png", "a/b.png", "a.b.png", "a.txt", "a", ".png", "a.png/"]) {
            expect(() => store.path("s-1", "tool", bad)).toThrow();
        }
        expect(() => store.path("s-1", "other" as "tool", "a.png")).toThrow();
        for (const ok of ["a.png", "A-1.jpg", "x.gif", "x.webp", "x.json", "x.part"]) {
            expect(store.path("s-1", "att", ok)).toBe(join(store.root, "s-1", "att", ok));
        }
    });

    test("reserve refuses anything but a positive safe integer", () => {
        for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53]) {
            expect(() => store.reserve("s-1", bad)).toThrow();
        }
        expect(() => store.reserve("../x", 1)).toThrow();
    });

    test("two reservations that together exceed the session budget: the second is null", () => {
        const first = store.reserve("s-1", SESSION_BUDGET - 10);
        expect(first).not.toBeNull();
        expect(store.reserve("s-1", 11)).toBeNull();
        expect(store.reserve("s-1", 10)).not.toBeNull();
    });

    test("a released reservation frees its bytes; a committed one keeps them", () => {
        const first = store.reserve("s-1", SESSION_BUDGET);
        expect(first).not.toBeNull();
        expect(store.reserve("s-1", 1)).toBeNull();
        first?.release();
        const second = store.reserve("s-1", SESSION_BUDGET);
        expect(second).not.toBeNull();
        expect(second?.commit()).toBe(true);
        // Releasing after commit changes nothing.
        second?.release();
        expect(store.reserve("s-1", 1)).toBeNull();
    });

    test("releaseCommitted gives committed bytes back to the session and instance, clamped at zero", () => {
        const committed = store.reserve("s-1", SESSION_BUDGET);
        expect(committed?.commit()).toBe(true);
        expect(store.reserve("s-1", 1)).toBeNull();
        store.releaseCommitted("s-1", 100);
        expect(store.reserve("s-1", 101)).toBeNull();
        expect(store.reserve("s-1", 100)?.commit()).toBe(true);
        // More than committed clamps: the session is empty, not negative.
        store.releaseCommitted("s-1", SESSION_BUDGET * 3);
        expect(store.reserve("s-1", SESSION_BUDGET + 1)).toBeNull();
        expect(store.reserve("s-1", SESSION_BUDGET)).not.toBeNull();
        // The instance budget is back too: four more full sessions fit beside it.
        for (let i = 0; i < 4; i += 1) {
            expect(store.reserve(`t-${i}`, SESSION_BUDGET)).not.toBeNull();
        }
        expect(store.reserve("t-9", 1)).toBeNull();
        // Unknown sessions are a no-op.
        store.releaseCommitted("never", 10);
    });

    test("the instance budget is shared by every session", () => {
        for (let i = 0; i < 5; i += 1) {
            expect(store.reserve(`s-${i}`, SESSION_BUDGET)).not.toBeNull();
        }
        expect(store.reserve("s-5", 1)).toBeNull();
    });

    test("removing a session right after a reservation with no write completes at once", async () => {
        const reservation = store.reserve("s-1", 100);
        expect(reservation).not.toBeNull();
        await mkdir(join(store.sessionDir("s-1"), "pending"), { recursive: true });
        await store.remove("s-1");
        expect(reservation?.signal.aborted).toBe(true);
        expect(await exists(store.sessionDir("s-1"))).toBe(false);
        // The cancelled reservation can neither write nor commit.
        expect(reservation?.openWriter()).toBeNull();
        expect(reservation?.commit()).toBe(false);
        // A removed session takes no new reservations.
        expect(store.reserve("s-1", 1)).toBeNull();
    });

    test("remove waits for a writer that holds an open file, and fence aborts it", async () => {
        const reservation = store.reserve("s-1", 100);
        const done = reservation?.openWriter();
        expect(done).toBeTruthy();
        let removed = false;
        const removal = store.remove("s-1").then(() => {
            removed = true;
        });
        await Bun.sleep(20);
        expect(reservation?.signal.aborted).toBe(true);
        expect(removed).toBe(false);
        reservation?.release();
        done?.();
        await removal;
        expect(removed).toBe(true);
    });

    test("fence refuses new reservations and cancels unused ones", () => {
        const unused = store.reserve("s-1", SESSION_BUDGET);
        store.fence("s-1");
        expect(unused?.signal.aborted).toBe(true);
        expect(store.reserve("s-1", 1)).toBeNull();
        // The cancelled bytes went back to the instance budget.
        for (let i = 0; i < 5; i += 1) {
            expect(store.reserve(`t-${i}`, SESSION_BUDGET)).not.toBeNull();
        }
    });

    test("remove on a missing session dir resolves", async () => {
        await store.remove("never-written");
        expect(await exists(store.sessionDir("never-written"))).toBe(false);
    });

    test("after a restart init restores usage, so a further reservation is refused", async () => {
        await seedFile("s-1", "tool", "img-1.png", SESSION_BUDGET - 100);
        await seedFile("s-1", "pending", "pending-1.png", 50);
        const part = await seedFile("s-1", "pending", "pending-2.part", 10);

        const restarted = createMediaStore(dataDir, "main");
        await restarted.init();
        expect(await exists(part)).toBe(false);
        expect(restarted.reserve("s-1", 51)).toBeNull();
        expect(restarted.reserve("s-1", 50)).not.toBeNull();
    });

    test("main and dev instances side by side never touch each other's stores", async () => {
        const dev = createMediaStore(dataDir, "dev-feature-x");
        await dev.init();
        expect(dev.root).toBe(join(dataDir, "sdk-media", "dev-feature-x"));

        await seedFile("s-1", "tool", "img-1.png", SESSION_BUDGET);
        const devPart = join(dev.sessionDir("s-1"), "pending", "p.part");
        await mkdir(join(dev.sessionDir("s-1"), "pending"), { recursive: true });
        await writeFile(devPart, "x");
        const old = new Date(Date.now() - 2 * 86_400_000);
        await utimes(dev.sessionDir("s-1"), old, old);

        // A restarted main sees only its own usage and leaves dev's part alone.
        const restarted = createMediaStore(dataDir, "main");
        await restarted.init();
        expect(restarted.reserve("s-1", 1)).toBeNull();
        expect(await exists(devPart)).toBe(true);
        // Dev's ledger does not include main's bytes.
        await dev.init();
        expect(await exists(devPart)).toBe(false);
        expect(dev.reserve("s-1", SESSION_BUDGET)).not.toBeNull();

        // Sweeping or removing on main never reaches dev's tree.
        await mkdir(join(dev.sessionDir("s-2"), "tool"), { recursive: true });
        await utimes(dev.sessionDir("s-2"), old, old);
        await restarted.sweepOrphans(new Set(), 0);
        await restarted.remove("s-2");
        expect(await exists(dev.sessionDir("s-2"))).toBe(true);
        expect(await exists(dev.sessionDir("s-1"))).toBe(true);
    });

    test("the sweep removes an unreferenced old store and keeps referenced or recent ones", async () => {
        const old = new Date(Date.now() - 2 * 86_400_000);
        for (const id of ["orphan-old", "kept-old", "orphan-new"]) {
            await seedFile(id, "tool", "img-1.png", 10);
        }
        for (const id of ["orphan-old", "kept-old"]) {
            await utimes(join(store.sessionDir(id), "tool"), old, old);
            await utimes(store.sessionDir(id), old, old);
        }
        // A stray entry that is not a session id is left alone.
        await writeFile(join(store.root, "notes.txt"), "x");

        const removed = await store.sweepOrphans(new Set(["kept-old"]), 86_400_000);
        expect(removed).toBe(1);
        expect((await readdir(store.root)).sort()).toEqual(["kept-old", "notes.txt", "orphan-new"]);
        // A swept session is fenced like any removed one.
        expect(store.reserve("orphan-old", 1)).toBeNull();
    });
});
