import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "crypto";
import { existsSync } from "fs";
import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { createClaudeSdkStore } from "../claude-sdk-store";

const REGISTRY = "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk";
const BUILT_IN = "0.3.355";
const GOOD_MODULE = "export const query = () => 'downloaded';\n";

type StoreDeps = Parameters<typeof createClaudeSdkStore>[0];
type Store = ReturnType<typeof createClaudeSdkStore>;

interface Release {
    claudeCodeVersion: string;
    tarball: Uint8Array;
    integrity: string;
    tarballUrl: string;
}

function sha512(bytes: Uint8Array): string {
    return `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
}

/** Answers like npm, for the versions a test publishes. */
class FakeRegistry {
    readonly releases = new Map<string, Release>();
    readonly requests: string[] = [];
    offline = false;
    /** Awaited before a request whose URL it is asked about is answered. */
    hold: ((url: string) => Promise<null> | undefined) | null = null;

    async publish(
        version: string,
        options: {
            files?: Record<string, string>;
            claudeCodeVersion?: string;
            release?: Partial<Release>;
        } = {},
    ): Promise<void> {
        const files = options.files ?? {
            "package/sdk.mjs": GOOD_MODULE,
            "package/package.json": JSON.stringify({ version }),
            "package/LICENSE.md": "licence",
            "package/bridge.mjs": "not kept",
        };
        const tarball = await new Bun.Archive(files, { compress: "gzip" }).bytes();
        this.releases.set(version, {
            claudeCodeVersion: options.claudeCodeVersion ?? version.replace(/^0\.3\./, "2.1."),
            tarball,
            integrity: sha512(tarball),
            tarballUrl: `${REGISTRY}/-/claude-agent-sdk-${version}.tgz`,
            ...options.release,
        });
    }

    downloads(): string[] {
        return this.requests.filter((url) => url.endsWith(".tgz"));
    }

    readonly fetch: NonNullable<StoreDeps["fetch"]> = async (url, { signal }) => {
        this.requests.push(url);
        const held = this.hold?.(url);
        if (held) {
            const aborted = Promise.withResolvers<never>();
            signal.addEventListener("abort", () => aborted.reject(new Error("aborted")));
            await Promise.race([held, aborted.promise]);
        }
        if (this.offline) throw new Error("offline");
        if (url === REGISTRY) {
            return Response.json({
                versions: Object.fromEntries([...this.releases.keys()].map((key) => [key, {}])),
            });
        }
        for (const [version, release] of this.releases) {
            if (url === release.tarballUrl)
                return new Response(new Blob([release.tarball.slice()]));
            if (url !== `${REGISTRY}/${version}`) continue;
            const { claudeCodeVersion, integrity, tarballUrl } = release;
            return Response.json({
                version,
                claudeCodeVersion,
                dist: { integrity, tarball: tarballUrl },
            });
        }
        return new Response("not found", { status: 404 });
    };
}

describe("Claude SDK store", () => {
    let dir: string;
    let registry: FakeRegistry;

    beforeEach(async () => {
        dir = join(await mkdtemp(join(tmpdir(), "claude-sdk-store-")), "claude-sdk");
        registry = new FakeRegistry();
    });

    afterEach(async () => {
        await rm(join(dir, ".."), { recursive: true, force: true });
    });

    function open(overrides: Partial<StoreDeps> = {}): Store {
        return createClaudeSdkStore({
            dir,
            instanceId: "main",
            builtInVersion: BUILT_IN,
            fetch: registry.fetch,
            log: () => {},
            ...overrides,
        });
    }

    /** A store after a restart that knows only what is on disk. */
    async function reopen(cliVersion: string, overrides: Partial<StoreDeps> = {}): Promise<Store> {
        const store = open(overrides);
        await store.init(cliVersion);
        return store;
    }

    async function readJson(name: string): Promise<unknown> {
        return JSON.parse(await readFile(join(dir, name), "utf-8"));
    }

    function versionFolders(): Promise<string[]> {
        return readdir(dir).then((names) => names.filter((name) => /^\d/.test(name)).sort());
    }

    describe("matching", () => {
        test("activates the SDK made for the installed CLI", async () => {
            await registry.publish("0.3.360");
            const store = open();
            await store.init("2.1.360");
            expect(store.active()).toBe(store.builtIn());
            expect(store.active()).toMatchObject({ version: BUILT_IN, builtIn: true });

            await store.follow("2.1.360");

            expect(store.active()).toMatchObject({ version: "0.3.360", builtIn: false });
            expect(store.active().query).not.toBe(store.builtIn().query);
            expect((await readdir(join(dir, "0.3.360"))).sort()).toEqual([
                "LICENSE.md",
                "package.json",
                "sdk.mjs",
                "taskflow.json",
            ]);
            expect(await readJson("state-main.json")).toEqual({
                active: "0.3.360",
                previous: null,
            });
        });

        test("picks the nearest older SDK when the exact one is missing", async () => {
            await registry.publish("0.3.357");
            await registry.publish("0.3.358");
            await registry.publish("0.3.359-beta.1", { claudeCodeVersion: "2.1.359" });
            await registry.publish("0.3.362");
            const store = open();
            await store.follow("2.1.360");
            expect(store.active().version).toBe("0.3.358");
        });

        test("passes over an SDK made for a newer CLI", async () => {
            await registry.publish("0.3.360", { claudeCodeVersion: "2.1.361" });
            await registry.publish("0.3.359", { claudeCodeVersion: "2.1.361" });
            await registry.publish("0.3.358");
            const store = open();
            await store.follow("2.1.360");
            expect(store.active().version).toBe("0.3.358");
        });

        test("an SDK made for a newer CLI than its number says is not kept for an older one", async () => {
            await registry.publish("0.3.358", { claudeCodeVersion: "2.1.360" });
            const store = open();
            await store.follow("2.1.360");
            expect(store.active().version).toBe("0.3.358");
            expect((await reopen("2.1.359")).active().builtIn).toBe(true);
            expect((await reopen("2.1.360")).active().version).toBe("0.3.358");
            await store.follow("2.1.359");
            expect(store.active().builtIn).toBe(true);
        });

        test.each(["2.1.355", "2.1.300", "2.2.0", "3.1.360", "2.1.360-beta.1", "nonsense"])(
            "CLI %s uses the built-in SDK without a lookup",
            async (cliVersion) => {
                await registry.publish("0.3.360");
                await registry.publish("0.4.0", { claudeCodeVersion: "2.2.0" });
                const store = open();
                await store.follow(cliVersion);
                expect(store.active()).toBe(store.builtIn());
                expect(registry.requests).toEqual([]);
            },
        );

        test("follows nothing when the built-in SDK is of another line", async () => {
            await registry.publish("0.3.360");
            const store = open({ builtInVersion: "0.4.2" });
            await store.follow("2.1.360");
            expect(store.active()).toBe(store.builtIn());
        });

        test("goes back to the built-in SDK for an older CLI, and to a fitting one for a slightly older CLI", async () => {
            await registry.publish("0.3.358");
            await registry.publish("0.3.360");
            const store = open();
            await store.follow("2.1.358");
            await store.follow("2.1.360");
            registry.offline = true;
            await store.follow("2.1.359");
            expect(store.active().version).toBe("0.3.358");
            await store.follow("2.1.350");
            expect(store.active()).toBe(store.builtIn());
        });

        test("looks nothing up when the active SDK is the exact match", async () => {
            await registry.publish("0.3.360");
            const store = open();
            await store.follow("2.1.360");
            registry.requests.length = 0;
            await store.follow("2.1.360");
            expect(registry.requests).toEqual([]);
        });

        test("an exact match published later replaces the nearest one", async () => {
            await registry.publish("0.3.358");
            const store = open();
            await store.follow("2.1.360");
            await store.follow("2.1.360");
            expect(registry.downloads()).toHaveLength(1);
            await registry.publish("0.3.360");
            await store.follow("2.1.360");
            expect(store.active().version).toBe("0.3.360");
            expect(await readJson("state-main.json")).toEqual({
                active: "0.3.360",
                previous: "0.3.358",
            });
        });
    });

    describe("downloads", () => {
        async function expectRefused(): Promise<void> {
            const store = open();
            await store.follow("2.1.360");
            expect(store.active()).toBe(store.builtIn());
            expect((await reopen("2.1.360")).active().builtIn).toBe(true);
            const left = existsSync(dir) ? await readdir(dir) : [];
            expect(left.filter((name) => name !== "bad.json")).toEqual([]);
        }

        test("refuses a wrong checksum", async () => {
            await registry.publish("0.3.360", {
                release: { integrity: sha512(new Uint8Array([1])) },
            });
            await expectRefused();
        });

        test("refuses a missing checksum", async () => {
            await registry.publish("0.3.360", { release: { integrity: "sha1-abc" } });
            await expectRefused();
        });

        test("refuses a truncated tarball", async () => {
            await registry.publish("0.3.360");
            const release = registry.releases.get("0.3.360");
            if (release) release.tarball = release.tarball.slice(0, 80);
            await expectRefused();
        });

        test("refuses a truncated tarball whose checksum matches", async () => {
            await registry.publish("0.3.360");
            const release = registry.releases.get("0.3.360");
            if (release) {
                release.tarball = release.tarball.slice(0, 80);
                release.integrity = sha512(release.tarball);
            }
            await expectRefused();
        });

        test.each([
            "https://evil.example/claude-agent-sdk-0.3.360.tgz",
            "http://registry.npmjs.org/claude-agent-sdk-0.3.360.tgz",
            "https://registry.npmjs.org.evil.example/x.tgz",
        ])("downloads nothing from %s", async (tarballUrl) => {
            await registry.publish("0.3.360", { release: { tarballUrl } });
            await expectRefused();
            expect(registry.downloads()).toEqual([]);
        });

        test("refuses a module without query, and takes the next lower one", async () => {
            await registry.publish("0.3.360", {
                files: {
                    "package/sdk.mjs": "export const other = 1;",
                    "package/package.json": "{}",
                },
            });
            await expectRefused();
            await registry.publish("0.3.359");
            const store = open();
            await store.follow("2.1.360");
            expect(store.active().version).toBe("0.3.359");
            expect(await versionFolders()).toEqual(["0.3.359"]);
            // Not again in this run.
            const count = registry.downloads().length;
            await store.follow("2.1.360");
            expect(registry.downloads()).toHaveLength(count);
        });

        test("refuses a module that throws while loading", async () => {
            await registry.publish("0.3.360", {
                files: { "package/sdk.mjs": "throw new Error('x');", "package/package.json": "{}" },
            });
            await expectRefused();
        });

        test("refuses an archive without the module", async () => {
            await registry.publish("0.3.360", { files: { "package/package.json": "{}" } });
            await expectRefused();
        });

        test("stops a download that is too large", async () => {
            await registry.publish("0.3.360");
            const store = open({ limits: { tarball: 50 } });
            await store.follow("2.1.360");
            expect(store.active().builtIn).toBe(true);
        });

        test("refuses an archive that unpacks to too much", async () => {
            await registry.publish("0.3.360");
            const store = open({ limits: { unpacked: 1_000 } });
            await store.follow("2.1.360");
            expect(store.active().builtIn).toBe(true);
        });

        test("refuses a module that is too large", async () => {
            await registry.publish("0.3.360");
            const store = open({ limits: { module: 10 } });
            await store.follow("2.1.360");
            expect(store.active().builtIn).toBe(true);
        });

        test("never writes by a path from the archive", async () => {
            await registry.publish("0.3.360", {
                files: {
                    "package/sdk.mjs": GOOD_MODULE,
                    "package/package.json": "{}",
                    "package/../../escaped.txt": "x",
                    "../escaped.txt": "x",
                },
            });
            const store = open();
            await store.follow("2.1.360");
            expect(store.active().version).toBe("0.3.360");
            expect(await readdir(join(dir, ".."))).toEqual(["claude-sdk"]);
            expect(await versionFolders()).toEqual(["0.3.360"]);
        });

        test("tries a failed download again on the next follow", async () => {
            await registry.publish("0.3.360");
            registry.offline = true;
            const store = open();
            await store.follow("2.1.360");
            expect(store.active().builtIn).toBe(true);
            registry.offline = false;
            await store.follow("2.1.360");
            expect(store.active().version).toBe("0.3.360");
        });

        test("a failed lookup keeps the active SDK", async () => {
            await registry.publish("0.3.360");
            const store = open();
            await store.follow("2.1.360");
            registry.offline = true;
            await store.follow("2.1.365");
            expect(store.active().version).toBe("0.3.360");
        });

        test("active() answers during a hanging download", async () => {
            await registry.publish("0.3.360");
            const gate = Promise.withResolvers<null>();
            registry.hold = (url) => (url.endsWith(".tgz") ? gate.promise : undefined);
            const store = open();
            const following = store.follow("2.1.360");
            while (registry.downloads().length === 0) await Bun.sleep(1);
            expect(store.active().version).toBe(BUILT_IN);
            gate.resolve(null);
            await following;
            expect(store.active().version).toBe("0.3.360");
        });

        test("gives up on a lookup that never answers", async () => {
            await registry.publish("0.3.360");
            registry.hold = () => new Promise<null>(() => {});
            const store = open({ lookupTimeoutMs: 10 });
            await store.follow("2.1.360");
            expect(store.active().builtIn).toBe(true);
        });

        test("uses what another backend has downloaded", async () => {
            await registry.publish("0.3.360");
            await open({ instanceId: "dev" }).follow("2.1.360");
            const store = open();
            await store.follow("2.1.360");
            expect(store.active().version).toBe("0.3.360");
            expect(registry.downloads()).toHaveLength(1);
        });
    });

    describe("after a restart", () => {
        test("goes back up to a stored match without the network", async () => {
            await registry.publish("0.3.358");
            await registry.publish("0.3.360");
            const store = open();
            for (const patch of [358, 360, 359]) await store.follow(`2.1.${patch}`);
            expect(store.active().version).toBe("0.3.358");
            registry.offline = true;
            await store.follow("2.1.360");
            expect(store.active().version).toBe("0.3.360");
        });

        test("goes back up to the nearest stored version without the network", async () => {
            await registry.publish("0.3.358");
            await registry.publish("0.3.360");
            const store = open();
            for (const patch of [358, 360, 359]) await store.follow(`2.1.${patch}`);
            registry.offline = true;
            await store.follow("2.1.361");
            expect(store.active().version).toBe("0.3.360");
        });

        test("loads the recorded choice without the network", async () => {
            await registry.publish("0.3.360");
            await open().follow("2.1.360");
            registry.offline = true;
            registry.requests.length = 0;
            const store = await reopen("2.1.361");
            expect(store.active().version).toBe("0.3.360");
            expect(registry.requests).toEqual([]);
        });

        test("another instance's choice is not ours", async () => {
            await registry.publish("0.3.360");
            await open({ instanceId: "dev" }).follow("2.1.360");
            expect((await reopen("2.1.360")).active().builtIn).toBe(true);
        });

        test("never loads a changed module, and downloads it again", async () => {
            await registry.publish("0.3.360");
            await open().follow("2.1.360");
            const marker = join(dir, "..", "ran");
            await writeFile(
                join(dir, "0.3.360", "sdk.mjs"),
                `import { writeFileSync } from "fs"; writeFileSync(${JSON.stringify(marker)}, ""); ${GOOD_MODULE}`,
            );
            const store = await reopen("2.1.360");
            expect(store.active().builtIn).toBe(true);
            expect(existsSync(join(dir, "0.3.360"))).toBe(false);
            await store.follow("2.1.360");
            expect(store.active().version).toBe("0.3.360");
            expect(existsSync(marker)).toBe(false);
        });

        test("does not load a recorded choice above the installed CLI", async () => {
            await registry.publish("0.3.360");
            await open().follow("2.1.360");
            expect((await reopen("2.1.358")).active().builtIn).toBe(true);
            expect(await versionFolders()).toEqual(["0.3.360"]);
        });

        test("does not load a recorded choice the built-in SDK has caught up with", async () => {
            await registry.publish("0.3.360");
            await open().follow("2.1.360");
            const store = await reopen("2.1.365", { builtInVersion: "0.3.360" });
            expect(store.active().builtIn).toBe(true);
        });

        test("uses the built-in SDK when the CLI version is unknown", async () => {
            await registry.publish("0.3.360");
            await open().follow("2.1.360");
            const store = open();
            await store.init(null);
            expect(store.active().builtIn).toBe(true);
        });

        test("a recorded choice that is no version is ignored", async () => {
            await mkdir(dir, { recursive: true });
            await writeFile(
                join(dir, "state-main.json"),
                JSON.stringify({ active: "../../evil", previous: 3 }),
            );
            expect((await reopen("2.1.360")).active().builtIn).toBe(true);
        });

        test("a damaged state file is ignored", async () => {
            await registry.publish("0.3.360");
            await mkdir(dir, { recursive: true });
            await writeFile(join(dir, "state-main.json"), "{");
            const store = await reopen("2.1.360");
            expect(store.active().builtIn).toBe(true);
            await store.follow("2.1.360");
            expect(store.active().version).toBe("0.3.360");
        });
    });

    describe("bad versions", () => {
        test("stay unused after a restart until a newer match exists", async () => {
            await registry.publish("0.3.360");
            const first = open();
            await first.follow("2.1.360");
            await first.markBad("0.3.360");
            expect(first.active().builtIn).toBe(true);
            expect(await readJson("bad.json")).toEqual({ versions: ["0.3.360"] });

            const store = await reopen("2.1.360");
            await store.follow("2.1.360");
            expect(store.active().builtIn).toBe(true);
            await registry.publish("0.3.361");
            await store.follow("2.1.361");
            expect(store.active().version).toBe("0.3.361");
        });

        test("marking takes effect at once and goes to the previous version", async () => {
            await registry.publish("0.3.358");
            await registry.publish("0.3.360");
            const store = open();
            await store.follow("2.1.358");
            await store.follow("2.1.360");
            const marked = store.markBad("0.3.360");
            expect(store.active().version).toBe("0.3.358");
            const markedToo = store.markBad("0.3.358");
            expect(store.active().builtIn).toBe(true);
            await Promise.all([marked, markedToo]);
            expect(await readJson("bad.json")).toEqual({ versions: ["0.3.358", "0.3.360"] });
        });

        test("the previous version is known after a restart too", async () => {
            await registry.publish("0.3.358");
            await registry.publish("0.3.360");
            const first = open();
            await first.follow("2.1.358");
            await first.follow("2.1.360");
            const store = await reopen("2.1.360");
            void store.markBad("0.3.360");
            expect(store.active().version).toBe("0.3.358");
        });

        test("a mark that can't be written still counts here", async () => {
            await registry.publish("0.3.360");
            const store = open();
            await store.follow("2.1.360");
            await mkdir(join(dir, "bad.json"));
            await store.markBad("0.3.360");
            expect(store.active().builtIn).toBe(true);
            await store.follow("2.1.360");
            expect(store.active().builtIn).toBe(true);
        });

        test("two stores keep both marks", async () => {
            const main = open();
            const dev = open({ instanceId: "dev" });
            await Promise.all([main.markBad("0.3.360"), dev.markBad("0.3.361")]);
            expect(await readJson("bad.json")).toEqual({ versions: ["0.3.360", "0.3.361"] });
        });

        test("the next follow drops a version the other store marked", async () => {
            await registry.publish("0.3.360");
            const main = open();
            const dev = open({ instanceId: "dev" });
            await main.follow("2.1.360");
            await dev.follow("2.1.360");
            await dev.markBad("0.3.360");
            expect(main.active().version).toBe("0.3.360");
            await main.follow("2.1.360");
            expect(main.active().builtIn).toBe(true);
        });

        test("a version marked during its download is not activated", async () => {
            await registry.publish("0.3.360");
            const gate = Promise.withResolvers<null>();
            registry.hold = (url) => (url.endsWith(".tgz") ? gate.promise : undefined);
            const store = open();
            const following = store.follow("2.1.360");
            while (registry.downloads().length === 0) await Bun.sleep(1);
            await open({ instanceId: "dev" }).markBad("0.3.360");
            gate.resolve(null);
            await following;
            expect(store.active().builtIn).toBe(true);
            expect((await reopen("2.1.360")).active().builtIn).toBe(true);
        });
    });

    describe("a version marked by another backend meanwhile", () => {
        test("is not gone back to when the CLI is downgraded", async () => {
            await registry.publish("0.3.358");
            await registry.publish("0.3.360");
            const store = open();
            await store.follow("2.1.358");
            await store.follow("2.1.360");
            await open({ instanceId: "dev" }).markBad("0.3.358");
            const seen: string[] = [];
            store.onActiveChanged(() => seen.push(store.active().version));
            await store.follow("2.1.359");
            expect(seen).toEqual([BUILT_IN]);
        });

        test("is not kept after going back to it", async () => {
            await registry.publish("0.3.358");
            await registry.publish("0.3.360");
            const store = open();
            await store.follow("2.1.358");
            await store.follow("2.1.360");
            await open({ instanceId: "dev" }).markBad("0.3.358");
            await store.markBad("0.3.360");
            expect(store.active().builtIn).toBe(true);
        });

        test("is not kept while the store is locked", async () => {
            await registry.publish("0.3.358");
            await registry.publish("0.3.360");
            const store = open();
            await store.follow("2.1.358");
            await store.follow("2.1.360");
            await open({ instanceId: "dev" }).markBad("0.3.358");
            await mkdir(join(dir, "store.lock"));
            const marked = store.markBad("0.3.360");
            for (let i = 0; i < 200 && !store.active().builtIn; i++) await Bun.sleep(5);
            const { builtIn } = store.active();
            await rm(join(dir, "store.lock"), { recursive: true });
            await marked;
            expect(builtIn).toBe(true);
        });

        test("is not kept when the mark comes during a check", async () => {
            await registry.publish("0.3.358");
            const store = open();
            await store.follow("2.1.358");
            await mkdir(join(dir, "store.lock"));
            const checked = store.follow("2.1.361");
            await Bun.sleep(20);
            await writeFile(join(dir, "bad.json"), JSON.stringify({ versions: ["0.3.358"] }));
            await rm(join(dir, "store.lock"), { recursive: true });
            await checked;
            expect(store.active().builtIn).toBe(true);
        });

        test("is not restored when the mark comes while it loads", async () => {
            const loading = join(dir, "..", "loading");
            const go = join(dir, "..", "go");
            const module = `
                import { existsSync, writeFileSync } from "fs";
                writeFileSync(${JSON.stringify(loading)}, "");
                while (!existsSync(${JSON.stringify(go)})) await Bun.sleep(1);
                export const query = () => {};`;
            await mkdir(join(dir, "0.3.360"), { recursive: true });
            await writeFile(join(dir, "0.3.360", "sdk.mjs"), module);
            await writeFile(
                join(dir, "0.3.360", "taskflow.json"),
                JSON.stringify({ sha512: sha512(Buffer.from(module)).slice("sha512-".length) }),
            );
            await writeFile(join(dir, "state-main.json"), JSON.stringify({ active: "0.3.360" }));
            const store = open();
            const restored = store.init("2.1.360");
            while (!existsSync(loading)) await Bun.sleep(1);
            await open({ instanceId: "dev" }).markBad("0.3.360");
            await writeFile(go, "");
            await restored;
            expect(store.active().builtIn).toBe(true);
        });
    });

    describe("cleanup", () => {
        test("keeps the active, the previous and other instances' versions", async () => {
            for (const patch of [356, 357, 358, 359]) await registry.publish(`0.3.${patch}`);
            await open({ instanceId: "dev" }).follow("2.1.356");
            const store = open();
            for (const patch of [357, 358, 359]) await store.follow(`2.1.${patch}`);
            expect(await versionFolders()).toEqual(["0.3.356", "0.3.358", "0.3.359"]);
        });

        test("keeps the version it would go back to after a downgrade", async () => {
            for (const patch of [358, 359, 360]) await registry.publish(`0.3.${patch}`);
            const store = open();
            for (const patch of [358, 360, 359]) await store.follow(`2.1.${patch}`);
            expect(await versionFolders()).toEqual(["0.3.358", "0.3.359"]);
            const restarted = await reopen("2.1.359");
            for (const each of [store, restarted]) {
                void each.markBad("0.3.359");
                expect(each.active().version).toBe("0.3.358");
            }
        });

        test("removes only old temporary folders", async () => {
            await registry.publish("0.3.360");
            await mkdir(join(dir, ".tmp-old"), { recursive: true });
            await mkdir(join(dir, ".tmp-new"));
            const longAgo = new Date(Date.now() - 25 * 60 * 60_000);
            await utimes(join(dir, ".tmp-old"), longAgo, longAgo);
            await open().follow("2.1.360");
            const temporary = (await readdir(dir)).filter((name) => name.startsWith(".tmp-"));
            expect(temporary).toEqual([".tmp-new"]);
        });

        test("removes no version when another instance's state can't be read", async () => {
            await registry.publish("0.3.356");
            await registry.publish("0.3.357");
            await open({ instanceId: "dev" }).follow("2.1.356");
            await writeFile(join(dir, "state-dev.json"), "{");
            await open().follow("2.1.357");
            expect(await versionFolders()).toEqual(["0.3.356", "0.3.357"]);
        });
    });

    describe("the newest wish", () => {
        test("wins over a slow lookup for an older CLI", async () => {
            await registry.publish("0.3.358");
            await registry.publish("0.3.360");
            const gate = Promise.withResolvers<null>();
            registry.hold = (url) => (url.endsWith("/0.3.358") ? gate.promise : undefined);
            const store = open();
            const slow = store.follow("2.1.358");
            while (registry.requests.length === 0) await Bun.sleep(1);
            const newer = store.follow("2.1.360");
            await Promise.all([slow, newer]);
            expect(store.active().version).toBe("0.3.360");
            gate.resolve(null);
            await Bun.sleep(5);
            expect(store.active().version).toBe("0.3.360");
            expect(registry.downloads()).toHaveLength(1);
        });

        test("repeated follows share one download", async () => {
            await registry.publish("0.3.360");
            const store = open();
            await Promise.all([store.follow("2.1.360"), store.follow("2.1.360")]);
            expect(registry.downloads()).toHaveLength(1);
        });

        test("for an older CLI leaves the active SDK at once, also while the worker waits", async () => {
            await registry.publish("0.3.358");
            await registry.publish("0.3.360");
            const store = open();
            await store.follow("2.1.358");
            await store.follow("2.1.360");
            await registry.publish("0.3.361");
            await mkdir(join(dir, "store.lock"));
            const newer = store.follow("2.1.361");
            await Bun.sleep(20);
            const older = store.follow("2.1.359");
            const { builtIn } = store.active();
            await rm(join(dir, "store.lock"), { recursive: true });
            await Promise.all([newer, older]);
            expect(builtIn).toBe(true);
            expect(store.active().version).toBe("0.3.358");
        });

        test("is handled when it comes just as the worker ends", async () => {
            await registry.publish("0.3.358");
            await registry.publish("0.3.360");
            const store = open();
            for (let ticks = 0; ticks < 5; ticks++) {
                await store.follow("2.1.358");
                let wait = store.follow("2.1.358").then(() => {});
                for (let tick = 0; tick < ticks; tick++) wait = wait.then(() => {});
                await wait;
                await store.follow("2.1.360");
                expect(store.active().version).toBe("0.3.360");
            }
        });
    });

    describe("the switch", () => {
        test("uses the built-in SDK at once and looks nothing up", async () => {
            await registry.publish("0.3.360");
            await registry.publish("0.3.361");
            const store = open();
            await store.follow("2.1.360");
            registry.requests.length = 0;
            store.setUseBuiltIn(true);
            expect(store.active()).toBe(store.builtIn());
            await store.follow("2.1.361");
            expect(store.active()).toBe(store.builtIn());
            expect(registry.requests).toEqual([]);
        });

        test("turned off, brings the stored match back without the network", async () => {
            await registry.publish("0.3.360");
            await open().follow("2.1.360");
            registry.offline = true;
            const store = open();
            store.setUseBuiltIn(true);
            await store.init("2.1.360");
            expect(store.active().builtIn).toBe(true);
            const changed = Promise.withResolvers<null>();
            store.onActiveChanged(() => changed.resolve(null));
            store.setUseBuiltIn(false);
            await changed.promise;
            expect(store.active().version).toBe("0.3.360");
        });

        test("turned off, looks for the version remembered meanwhile", async () => {
            await registry.publish("0.3.361");
            const store = open();
            store.setUseBuiltIn(true);
            await store.follow("2.1.361");
            const changed = Promise.withResolvers<null>();
            store.onActiveChanged(() => changed.resolve(null));
            store.setUseBuiltIn(false);
            await changed.promise;
            expect(store.active().version).toBe("0.3.361");
        });

        test("off and on again during a restore ends on the built-in SDK", async () => {
            await registry.publish("0.3.360");
            const store = open();
            await store.follow("2.1.360");
            store.setUseBuiltIn(true);
            await store.follow("2.1.360");
            const seen: string[] = [];
            store.onActiveChanged(() => seen.push(store.active().version));
            // The restore begins in the same turn as the switch goes off.
            store.setUseBuiltIn(false);
            store.setUseBuiltIn(true);
            await store.follow("2.1.360");
            expect(store.active()).toBe(store.builtIn());
            expect(seen).toEqual([]);
        });

        test("on stops a running download", async () => {
            await registry.publish("0.3.360");
            registry.hold = (url) =>
                url.endsWith(".tgz") ? new Promise<null>(() => {}) : undefined;
            const store = open();
            const following = store.follow("2.1.360");
            while (registry.downloads().length === 0) await Bun.sleep(1);
            store.setUseBuiltIn(true);
            await following;
            expect(store.active()).toBe(store.builtIn());
        });
    });

    test("tells about every change of the active SDK", async () => {
        await registry.publish("0.3.360");
        const store = open();
        const seen: string[] = [];
        const remove = store.onActiveChanged(() => seen.push(store.active().version));
        await store.follow("2.1.360");
        await store.follow("2.1.360");
        store.setUseBuiltIn(true);
        store.setUseBuiltIn(true);
        store.setUseBuiltIn(false);
        await store.follow("2.1.360");
        await store.markBad("0.3.360");
        expect(seen).toEqual(["0.3.360", BUILT_IN, "0.3.360", BUILT_IN]);
        remove();
        store.setUseBuiltIn(true);
        expect(seen).toHaveLength(4);
    });
});
