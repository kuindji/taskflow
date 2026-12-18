import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { readOrCreateMediaSigningKey } from "../../src/config";

describe("readOrCreateMediaSigningKey", () => {
    test("mints a key once per instance and keeps it private", async () => {
        const dir = await mkdtemp(join(tmpdir(), "media-key-"));
        try {
            const first = readOrCreateMediaSigningKey(dir, "main");
            expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
            expect(readOrCreateMediaSigningKey(dir, "main")).toBe(first);
            const file = join(dir, "media-signing-key-main");
            expect((await readFile(file, "utf-8")).trim()).toBe(first);
            if (process.platform !== "win32") {
                expect((await stat(file)).mode & 0o777).toBe(0o600);
            }
            expect(readOrCreateMediaSigningKey(dir, "dev-feature-x")).not.toBe(first);
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
});
