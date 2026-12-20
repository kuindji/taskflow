import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPreviewBrowser } from "../preview-browser";

async function failureMessage(promise: Promise<unknown>): Promise<string> {
    try {
        await promise;
    } catch (error) {
        if (error instanceof Error) return error.message;
        throw error;
    }
    throw new Error("Expected promise to reject");
}
const dirs: string[] = [];
afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

// Minimal stored ZIP fixtures exercise the actual lazy archive reader, not an extractor mock.
function zip(entries: { name: string; mode?: number; flags?: number; compression?: number }[]) {
    const locals: Buffer[] = [],
        centrals: Buffer[] = [];
    let offset = 0;
    for (const entry of entries) {
        const name = Buffer.from(entry.name),
            body = Buffer.from("browser");
        let crc = 0xffffffff;
        for (const byte of body) {
            crc ^= byte;
            for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
        }
        crc = (crc ^ 0xffffffff) >>> 0;
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(entry.flags ?? 0, 6);
        local.writeUInt16LE(entry.compression ?? 0, 8);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(body.length, 18);
        local.writeUInt32LE(body.length, 22);
        local.writeUInt16LE(name.length, 26);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50);
        central.writeUInt16LE(0x0314, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(entry.flags ?? 0, 8);
        central.writeUInt16LE(entry.compression ?? 0, 10);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(body.length, 20);
        central.writeUInt32LE(body.length, 24);
        central.writeUInt16LE(name.length, 28);
        central.writeUInt32LE(((entry.mode ?? 0o100755) << 16) >>> 0, 38);
        central.writeUInt32LE(offset, 42);
        locals.push(local, name, body);
        centrals.push(central, name);
        offset += local.length + name.length + body.length;
    }
    const directory = Buffer.concat(centrals),
        end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, directory, end]);
}
const binary = "chrome-headless-shell-mac-arm64/chrome-headless-shell";
async function fixture(
    bytes = zip([{ name: binary }]),
    overrides: { bytes?: number; sha256?: string } = {},
) {
    const baseDir = await mkdtemp(join(tmpdir(), "taskflow-browser-test-"));
    dirs.push(baseDir);
    let downloads = 0;
    const release = {
        version: "test",
        platform: "mac-arm64",
        url: "https://invalid.test/browser.zip",
        bytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        ...overrides,
    };
    const browser = createPreviewBrowser({
        baseDir,
        release,
        platform: "darwin",
        fetch: async () => {
            downloads++;
            return new Response(bytes);
        },
    });
    return { browser, baseDir, downloads: () => downloads };
}
test("correct archive installs an executable once for concurrent callers", async () => {
    const f = await fixture();
    expect(f.browser.installed()).toBeNull();
    const [one, two] = await Promise.all([f.browser.executable(), f.browser.executable()]);
    expect(one).toBe(two);
    expect(f.downloads()).toBe(1);
    expect(f.browser.installed()).toBe(one);
    expect((await stat(one)).mode & 0o111).not.toBe(0);
    expect(
        createPreviewBrowser({
            baseDir: f.baseDir,
            release: { version: "test", platform: "mac-arm64", url: "", bytes: 0, sha256: "" },
            platform: "darwin",
        }).installed(),
    ).toBe(one);
});
for (const override of [{ bytes: 1 }, { sha256: "0".repeat(64) }])
    test(`rejects pinned mismatch ${JSON.stringify(override)}`, async () => {
        const f = await fixture(undefined, override);
        expect(await failureMessage(f.browser.executable())).toMatch(/size|SHA-256/);
        expect(f.browser.installed()).toBeNull();
        expect(await readdir(join(f.baseDir, "tools/chrome-headless-shell/mac-arm64"))).toEqual([]);
    });
for (const entry of [
    { name: "chrome-headless-shell-mac-arm64/../x" },
    { name: binary, mode: 0o120777 },
    { name: "other/chrome-headless-shell" },
    { name: binary, flags: 1 },
    { name: binary, compression: 12 },
])
    test(`rejects unsafe entry ${JSON.stringify(entry)}`, async () => {
        const f = await fixture(zip([{ name: binary }, entry]));
        expect(await failureMessage(f.browser.executable())).toMatch("unsafe entry");
        expect(f.browser.installed()).toBeNull();
        expect(await readdir(join(f.baseDir, "tools/chrome-headless-shell/mac-arm64"))).toEqual([]);
    });
test("unsupported platform", async () => {
    const f = await fixture();
    const browser = createPreviewBrowser({ baseDir: f.baseDir, release: null });
    expect(browser.installed()).toBeNull();
    expect(await failureMessage(browser.executable())).toMatch("not supported");
});
test("aborting a caller leaves the shared install running", async () => {
    const f = await fixture();
    const controller = new AbortController();
    const first = f.browser.executable(controller.signal);
    controller.abort();
    expect(await failureMessage(first)).toMatch(/.+/);
    const executable = await f.browser.executable();
    expect(f.browser.installed()).toBe(executable);
    expect(f.downloads()).toBe(1);
});

test("bounded wait reports installing and a later caller reuses the installation", async () => {
    const f = await fixture();
    const bytes = zip([{ name: binary }]);
    let finish: (() => void) | undefined;
    const blocked = new Promise<void>((resolve) => {
        finish = resolve;
    });
    const browser = createPreviewBrowser({
        baseDir: f.baseDir,
        platform: "darwin",
        waitMs: 50,
        release: {
            version: "test",
            platform: "mac-arm64",
            url: "https://invalid.test",
            bytes: bytes.length,
            sha256: createHash("sha256").update(bytes).digest("hex"),
        },
        fetch: async () => {
            await blocked;
            return new Response(bytes);
        },
    });
    expect(await failureMessage(browser.executable())).toMatch(
        "Taskflow is installing its headless browser",
    );
    finish?.();
    const executable = await browser.executable();
    expect(browser.installed()).toBe(executable);
});
