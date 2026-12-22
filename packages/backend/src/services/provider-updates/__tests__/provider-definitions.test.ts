import { afterAll, describe, expect, test } from "bun:test";
import type { AgentType } from "@taskflow/shared";
import { readVersion, resolveProviderPlan } from "../provider-definitions";

type PlanDeps = NonNullable<Parameters<typeof resolveProviderPlan>[1]>;

const HOME = "/home/me";
const NPM = "https://registry.npmjs.org";
const MANIFESTS = "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";

interface Machine {
    /** Real path by path; a path that is not listed is its own real path. */
    links?: Record<string, string>;
    files?: Record<string, string>;
    /** Body by URL; anything else answers 404. */
    web?: Record<string, string>;
    deps?: PlanDeps;
}

function agent(type: AgentType, path: string, version = "1.0.0") {
    return { type, available: true, path, version };
}

function machine({ links = {}, files = {}, web = {}, deps = {} }: Machine = {}) {
    const requested: string[] = [];
    const planDeps: PlanDeps = {
        fetch: (url) => {
            requested.push(url);
            const body = web[url];
            return Promise.resolve(new Response(body ?? "", { status: body ? 200 : 404 }));
        },
        realpath: (path) => Promise.resolve(links[path] ?? path),
        readFile: (path) =>
            path in files ? Promise.resolve(files[path]) : Promise.reject(new Error("ENOENT")),
        which: (name) => (name === "node" ? "/shared/bin/node" : null),
        homeDir: HOME,
        platform: "darwin",
        arch: "arm64",
        env: {},
        ...deps,
    };
    return { planDeps, requested };
}

const npmBody = (version: string, node?: string) =>
    JSON.stringify({ version, ...(node ? { engines: { node } } : {}) });

describe("readVersion", () => {
    test.each([
        ["opencode v2.0.29", "2.0.29"],
        ["2.1.355 (Claude Code)", "2.1.355"],
        ["2.6.6-rc.1", "2.6.6-rc.1"],
        ["codex-cli 0.179.0\n", "0.179.0"],
        ["1.2.3+build.5", "1.2.3+build.5"],
        ["cli 1.2.3-rc.1.", "1.2.3-rc.1"],
        ["0.0.20261222123456", "0.0.20261222123456"],
    ])("reads %p", (output, version) => {
        expect(readVersion(output)).toBe(version);
    });

    test.each([
        "unknown",
        "",
        "1.2",
        "10.0.0.1",
        "1.2.3-",
        "1.2.3-.",
        "1.2.3-rc+",
        "1.2.3-rc..1",
        "1.2.99999999999999999999999",
    ])("finds no version in %p", (output) => {
        expect(readVersion(output)).toBeNull();
    });
});

describe("update command and latest version", () => {
    test("Claude, native: its own channel file", async () => {
        const url = "https://downloads.claude.ai/claude-code-releases/latest";
        const { planDeps } = machine({
            links: { "/bin/claude": `${HOME}/.local/share/claude/versions/2.1.350` },
            web: { [url]: "2.1.355\n" },
        });
        const plan = await resolveProviderPlan(agent("claude", "/bin/claude"), planDeps);
        expect(plan.command).toEqual({ argv: ["/bin/claude", "update"] });
        expect(plan.latestSource).toBe(url);
        expect(await plan.lookupLatest()).toEqual({ version: "2.1.355" });
    });

    test.each([
        [{}, `${HOME}/.claude/settings.json`],
        [{ CLAUDE_CONFIG_DIR: "/work/claude" }, "/work/claude/settings.json"],
    ])("Claude, native, follows the stable channel (env %p)", async (env, settings) => {
        const { planDeps } = machine({
            links: { "/bin/claude": "/data/claude/versions/2.1.350" },
            files: { [settings]: '{"autoUpdatesChannel":"stable"}' },
            deps: { env },
        });
        const plan = await resolveProviderPlan(agent("claude", "/bin/claude"), planDeps);
        expect(plan.latestSource).toBe("https://downloads.claude.ai/claude-code-releases/stable");
    });

    test.each(["not json", "null", '{"autoUpdatesChannel":"../evil"}'])(
        "Claude, native, uses the latest channel with settings %p",
        async (settings) => {
            const { planDeps } = machine({
                links: { "/bin/claude": "/data/claude/versions/2.1.350" },
                files: { [`${HOME}/.claude/settings.json`]: settings },
            });
            const plan = await resolveProviderPlan(agent("claude", "/bin/claude"), planDeps);
            expect(plan.latestSource).toEndWith("/latest");
        },
    );

    test.each<[AgentType, string, string[], string]>([
        ["claude", "1.0.0", ["update"], "@anthropic-ai/claude-code"],
        ["codex", "0.178.0", ["update"], "@openai/codex"],
        ["opencode", "opencode v2.0.29", ["upgrade"], "@opencode/cli"],
        ["opencode", "10.0.0", ["upgrade"], "@opencode/cli"],
        ["opencode", "1.19.0", ["upgrade"], "opencode-ai"],
        ["pi", "0.74.2", ["update", "--self"], "@earendil-works/pi-coding-agent"],
    ])("%s %s updates itself and looks at npm", async (type, version, args, pkg) => {
        const url = `${NPM}/${pkg}/latest`;
        const { planDeps, requested } = machine({ web: { [url]: npmBody("9.9.9", ">=20") } });
        const path = `/opt/lib/node_modules/${type}/cli.js`;
        const plan = await resolveProviderPlan(agent(type, path, version), planDeps);
        expect(plan.command).toEqual({ argv: [path, ...args] });
        expect(plan.latestSource).toBe(url);
        expect(await plan.lookupLatest()).toEqual({ version: "9.9.9", nodeRange: ">=20" });
        expect(requested).toEqual([url]);
    });

    test("Kimi, native: the vendor's install script", async () => {
        const url = "https://code.kimi.com/kimi-code/latest";
        const { planDeps } = machine({
            links: { "/bin/kimi": `${HOME}/.kimi-code/bin/kimi` },
            web: { [url]: "2.10.2\n" },
        });
        const plan = await resolveProviderPlan(agent("kimi", "/bin/kimi"), planDeps);
        expect(plan.command).toEqual({
            argv: [
                "bash",
                "-c",
                "set -o pipefail; curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash",
            ],
            env: { KIMI_INSTALL_DIR: `${HOME}/.kimi-code`, KIMI_NO_MODIFY_PATH: "1" },
        });
        expect(plan.latestSource).toBe(url);
        expect(await plan.lookupLatest()).toEqual({ version: "2.10.2" });
    });

    test("Kimi, native, when the home folder itself is a link", async () => {
        const { planDeps } = machine({
            links: {
                [HOME]: "/data/me",
                [`${HOME}/.kimi-code/bin/kimi`]: "/data/me/.kimi-code/bin/kimi",
            },
        });
        const plan = await resolveProviderPlan(
            agent("kimi", `${HOME}/.kimi-code/bin/kimi`),
            planDeps,
        );
        expect(plan.command).toMatchObject({ env: { KIMI_INSTALL_DIR: "/data/me/.kimi-code" } });
    });

    test.each([
        "/opt/lib/node_modules/@moonshot-ai/kimi-code/dist/main.mjs",
        "/usr/bin/kimi",
        "/srv/kimi/bin/kimi",
    ])("Kimi at %s is updated by hand", async (path) => {
        const { planDeps } = machine();
        const plan = await resolveProviderPlan(agent("kimi", path), planDeps);
        expect(plan.command).toBe("Update it in a terminal with kimi upgrade");
        expect(plan.latestSource).toBe(`${NPM}/@moonshot-ai/kimi-code/latest`);
    });

    test("Antigravity: the updater manifest, with its updater switched on", async () => {
        const url = `${MANIFESTS}/darwin_arm64.json`;
        const { planDeps } = machine({ web: { [url]: '{"version":"1.6.2"}' } });
        const plan = await resolveProviderPlan(agent("antigravity", "/bin/agy"), planDeps);
        expect(plan.command).toEqual({
            argv: ["/bin/agy", "update"],
            unsetEnv: ["AGY_CLI_DISABLE_AUTO_UPDATE"],
        });
        expect(plan.latestSource).toBe(url);
        expect(await plan.lookupLatest()).toEqual({ version: "1.6.2" });
    });

    test.each<[NodeJS.Platform, string, boolean, string]>([
        ["linux", "x64", false, "linux_amd64"],
        ["linux", "arm64", true, "linux_arm64_musl"],
        ["win32", "x64", false, "windows_amd64"],
    ])("Antigravity on %s %s (musl %p) reads %s", async (platform, arch, musl, target) => {
        const { planDeps } = machine({
            deps: {
                platform,
                arch,
                realpath: (path) =>
                    path.startsWith("/lib/libc.musl-") && !musl
                        ? Promise.reject(new Error("ENOENT"))
                        : Promise.resolve(path),
            },
        });
        const plan = await resolveProviderPlan(agent("antigravity", "/bin/agy"), planDeps);
        expect(plan.latestSource).toBe(`${MANIFESTS}/${target}.json`);
    });

    test("Antigravity on a machine it is not built for has no latest version", async () => {
        const { planDeps, requested } = machine({ deps: { arch: "ia32" } });
        const plan = await resolveProviderPlan(agent("antigravity", "/bin/agy"), planDeps);
        expect(await plan.lookupLatest()).toBeNull();
        expect(requested).toEqual([]);
    });

    test.each<[AgentType, string]>([
        ["claude", "claude update"],
        ["codex", "codex update"],
        ["opencode", "opencode upgrade"],
        ["pi", "pi update --self"],
        ["kimi", "kimi upgrade"],
        ["antigravity", "agy update"],
    ])("Windows: %s is updated by hand", async (type, command) => {
        const { planDeps } = machine({ deps: { platform: "win32", arch: "x64" } });
        const plan = await resolveProviderPlan(agent(type, `C:\\bin\\${type}.cmd`), planDeps);
        expect(plan.command).toBe(`Update it in a terminal with ${command}`);
    });

    test.each([
        "C:\\Users\\me\\.local\\bin\\claude.exe",
        "C:\\Users\\me\\.LOCAL\\Bin\\Claude.EXE",
        "C:\\data\\CLAUDE\\Versions\\claude.exe",
    ])("Windows: a native Claude at %s still reads its channel", async (path) => {
        const { planDeps } = machine({ deps: { platform: "win32", arch: "x64" } });
        const plan = await resolveProviderPlan(agent("claude", path), planDeps);
        expect(plan.latestSource).toBe("https://downloads.claude.ai/claude-code-releases/latest");
    });
});

describe("the Node a CLI runs on", () => {
    const real = "/opt/lib/node_modules/pi/dist/cli.js";
    test.each([
        ["#!/usr/bin/env node\nimport x", "/shared/bin/node"],
        ["#!/usr/bin/env -S node --no-warnings\n", "/shared/bin/node"],
        ["#!/opt/node22/bin/node\n", "/opt/node22/bin/node"],
        ["#!/opt/node22/bin/node --no-warnings\r\n", "/opt/node22/bin/node"],
        ["#!/bin/sh\nexec node x", null],
        ["#!./node\n", null],
        ["#!/usr/bin/env bash\n", null],
        ["\u00cf\u00fa\u00ed\u00fe\u0007", null],
    ])("from %p", async (head, nodePath) => {
        const { planDeps } = machine({ links: { "/bin/pi": real }, files: { [real]: head } });
        const plan = await resolveProviderPlan(agent("pi", "/bin/pi"), planDeps);
        expect(plan.nodePath).toBe(nodePath);
    });

    test("is unknown when the file cannot be read", async () => {
        const { planDeps } = machine();
        const plan = await resolveProviderPlan(agent("pi", "/bin/pi"), planDeps);
        expect(plan.nodePath).toBeNull();
    });
});

describe("a lookup without an answer", () => {
    const servers: Bun.Server<undefined>[] = [];
    afterAll(() => Promise.all(servers.map((server) => server.stop(true))));

    async function lookup(type: AgentType, answer: PlanDeps["fetch"], timeoutMs?: number) {
        const { planDeps } = machine({
            links: { "/bin/kimi": `${HOME}/.kimi-code/bin/kimi` },
            deps: { fetch: answer, lookupTimeoutMs: timeoutMs },
        });
        return (await resolveProviderPlan(agent(type, `/bin/${type}`), planDeps)).lookupLatest();
    }

    test.each<AgentType>(["codex", "kimi"])("%s: a 500 with a version in it", async (type) => {
        const body = type === "codex" ? npmBody("9.9.9") : "9.9.9";
        expect(
            await lookup(type, () => Promise.resolve(new Response(body, { status: 500 }))),
        ).toBeNull();
    });

    test.each<AgentType>(["codex", "kimi", "antigravity"])("%s: an HTML page", async (type) => {
        const page = "<html><title>Sign in to Wi-Fi 1.2.3</title></html>";
        expect(await lookup(type, () => Promise.resolve(new Response(page)))).toBeNull();
    });

    test.each(["2.0", "1.2.3-.", "1.2.3-", "1.2.99999999999999999999999"])(
        "a version that is not N.N.N: %p",
        async (version) => {
            expect(
                await lookup("codex", () => Promise.resolve(Response.json({ version }))),
            ).toBeNull();
        },
    );

    test("a network error", async () => {
        expect(await lookup("codex", () => Promise.reject(new TypeError("offline")))).toBeNull();
    });

    test("a server that never finishes its body", async () => {
        const server = Bun.serve({
            port: 0,
            fetch: () =>
                new Response(
                    new ReadableStream({
                        start(controller) {
                            controller.enqueue(new TextEncoder().encode('{"version":'));
                        },
                    }),
                ),
        });
        servers.push(server);
        expect(await lookup("codex", (_url, init) => fetch(server.url, init), 100)).toBeNull();
    });
});
