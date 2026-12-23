import { realpath } from "fs/promises";
import { homedir } from "os";
import { basename, dirname, isAbsolute, join } from "path";
import type { AgentAvailability, AgentType } from "@taskflow/shared";
import { inheritedAgentHome } from "../agent-accounts";
import { AGENT_CLI_COMMANDS } from "../runtime-detector";
import { buildShellPath } from "../shell-path";

const LOOKUP_TIMEOUT_MS = 8_000;
const CLAUDE_RELEASES = "https://downloads.claude.ai/claude-code-releases";
const KIMI_RELEASES = "https://code.kimi.com/kimi-code";
const ANTIGRAVITY_MANIFESTS =
    "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";

// Longer numbers are not versions, and `Bun.semver` throws on them.
const NUMBER = String.raw`\d{1,15}`;
const SUFFIX = String.raw`[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*`;
const VERSION = String.raw`${NUMBER}\.${NUMBER}\.${NUMBER}(?:-${SUFFIX})?(?:\+${SUFFIX})?`;
const VERSION_ONLY = new RegExp(`^${VERSION}$`);
const VERSION_INSIDE = new RegExp(String.raw`(?<![\d.])${VERSION}(?![0-9A-Za-z+-]|\.[\d.])`);

export interface ProviderCommand {
    argv: string[];
    env?: Record<string, string>;
    unsetEnv?: string[];
}

export interface LatestVersion {
    version: string;
    nodeRange?: string;
}

interface ProviderPlan {
    /** null when there is no usable answer. */
    lookupLatest(): Promise<LatestVersion | null>;
    /** A string is the reason there is no command. */
    command: ProviderCommand | string;
    /** Where the version comes from; a cached answer is only reused for the same source. */
    latestSource: string;
    /** The Node that runs this CLI when it is a Node script; its engines range then applies. */
    nodePath: string | null;
}

interface ProviderPlanDeps {
    fetch?: (url: string, init: { signal: AbortSignal }) => Promise<Response>;
    realpath?: (path: string) => Promise<string>;
    /** The start of the file, or all of it without `maxBytes`. */
    readFile?: (path: string, maxBytes?: number) => Promise<string>;
    which?: (name: string) => string | null;
    homeDir?: string;
    platform?: NodeJS.Platform;
    arch?: string;
    env?: Record<string, string | undefined>;
    lookupTimeoutMs?: number;
}

/** The full version, prerelease included, inside `--version` output; null when there is none. */
export function readVersion(output: string): string | null {
    return VERSION_INSIDE.exec(output)?.[0] ?? null;
}

function parseJson(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}

function field(value: unknown, key: string): unknown {
    return typeof value === "object" && value !== null
        ? (value as Record<string, unknown>)[key]
        : undefined;
}

function parseTextRelease(body: string): LatestVersion | null {
    const version = body.trim();
    return VERSION_ONLY.test(version) ? { version } : null;
}

/** An npm manifest, or any other JSON with a `version`. */
function parseJsonRelease(body: string): LatestVersion | null {
    const manifest = parseJson(body);
    const version = field(manifest, "version");
    if (typeof version !== "string" || !VERSION_ONLY.test(version)) return null;
    const nodeRange = field(field(manifest, "engines"), "node");
    return typeof nodeRange === "string" ? { version, nodeRange } : { version };
}

// Adapted from t3code (MIT, https://github.com/pingdotgg/t3code, 7d71ff40): apps/server/src/provider/antigravityCliRelease.ts
function antigravityCliTarget(
    platform: NodeJS.Platform,
    arch: string,
    musl: boolean,
): string | null {
    if (!["darwin", "linux", "win32"].includes(platform) || !["x64", "arm64"].includes(arch)) {
        return null;
    }
    const os = platform === "win32" ? "windows" : platform;
    const cpu = arch === "x64" ? "amd64" : arch;
    return `${os}_${cpu}${platform === "linux" && musl ? "_musl" : ""}`;
}

// Adapted from t3code (MIT, https://github.com/pingdotgg/t3code, 7d71ff40): apps/server/src/provider/Drivers/ClaudeMaintenance.ts
function isNativeClaude(realPath: string, platform: NodeJS.Platform): boolean {
    const slashed = realPath.replaceAll("\\", "/");
    const path = platform === "win32" ? slashed.toLowerCase() : slashed;
    return (
        path.includes("/.local/share/claude/") ||
        path.includes("/claude/versions/") ||
        (platform === "win32" && path.endsWith("/.local/bin/claude.exe"))
    );
}

/** The Node named by a script's `#!` line; null for other interpreters and for binaries. */
function readNodePath(head: string, which: (name: string) => string | null): string | null {
    const [interpreter, ...args] = /^#!\s*(.+)/.exec(head)?.[1].trim().split(/\s+/) ?? [];
    if (!interpreter) return null;
    if (basename(interpreter) === "env") {
        return args.find((arg) => !arg.startsWith("-")) === "node" ? which("node") : null;
    }
    return isAbsolute(interpreter) && basename(interpreter) === "node" ? interpreter : null;
}

/** How to update this installed CLI, and where to look up its latest version. */
export async function resolveProviderPlan(
    agent: AgentAvailability,
    deps: ProviderPlanDeps = {},
): Promise<ProviderPlan> {
    const {
        fetch: request = fetch,
        realpath: resolvePath = realpath,
        readFile = (path, maxBytes) => Bun.file(path).slice(0, maxBytes).text(),
        which = (name) => Bun.which(name, { PATH: buildShellPath() }),
        homeDir = homedir(),
        platform = process.platform,
        arch = process.arch,
        env = process.env,
        lookupTimeoutMs = LOOKUP_TIMEOUT_MS,
    } = deps;
    const realOrSame = (path: string) => resolvePath(path).catch(() => path);

    const realPath = await realOrSame(agent.path);
    const head = await readFile(realPath, 512).catch(() => "");
    const nodePath = readNodePath(head, which);

    function plan(
        command: ProviderCommand | string,
        url: string,
        parse: (body: string) => LatestVersion | null,
    ): ProviderPlan {
        return {
            command,
            latestSource: url,
            nodePath,
            async lookupLatest() {
                try {
                    const signal = AbortSignal.timeout(lookupTimeoutMs);
                    const response = await request(url, { signal });
                    return response.ok ? parse(await response.text()) : null;
                } catch {
                    return null;
                }
            },
        };
    }
    const byHand = (args: string) =>
        `Update it in a terminal with ${AGENT_CLI_COMMANDS[agent.type]} ${args}`;
    /** The CLI's own update command. */
    const itself = (args: string[], unsetEnv?: string[]): ProviderCommand | string =>
        platform === "win32"
            ? byHand(args.join(" "))
            : { argv: [agent.path, ...args], ...(unsetEnv ? { unsetEnv } : {}) };
    const npm = (command: ProviderCommand | string, name: string) =>
        plan(command, `https://registry.npmjs.org/${name}/latest`, parseJsonRelease);

    const resolvers: Record<AgentType, () => Promise<ProviderPlan> | ProviderPlan> = {
        async claude() {
            const command = itself(["update"]);
            if (!isNativeClaude(realPath, platform)) {
                return npm(command, "@anthropic-ai/claude-code");
            }
            const settings = await readFile(
                join(inheritedAgentHome("claude", env, homeDir), "settings.json"),
            ).catch(() => "");
            const stable = field(parseJson(settings), "autoUpdatesChannel") === "stable";
            return plan(
                command,
                `${CLAUDE_RELEASES}/${stable ? "stable" : "latest"}`,
                parseTextRelease,
            );
        },
        codex: () => npm(itself(["update"]), "@openai/codex"),
        opencode() {
            const version = readVersion(agent.version);
            const isV1 = version !== null && Number.parseInt(version, 10) < 2;
            return npm(itself(["upgrade"]), isV1 ? "opencode-ai" : "@opencode/cli");
        },
        pi: () => npm(itself(["update", "--self"]), "@earendil-works/pi-coding-agent"),
        async kimi() {
            const native = join(await realOrSame(homeDir), ".kimi-code", "bin", "kimi");
            if (platform === "win32" || realPath !== native) {
                return npm(byHand("upgrade"), "@moonshot-ai/kimi-code");
            }
            // `kimi upgrade` only updates from a terminal; this is the command it runs there.
            const command: ProviderCommand = {
                argv: [
                    "bash",
                    "-c",
                    `set -o pipefail; curl -fsSL ${KIMI_RELEASES}/install.sh | bash`,
                ],
                env: { KIMI_INSTALL_DIR: dirname(dirname(native)), KIMI_NO_MODIFY_PATH: "1" },
            };
            return plan(command, `${KIMI_RELEASES}/latest`, parseTextRelease);
        },
        async antigravity() {
            const command = itself(["update"], ["AGY_CLI_DISABLE_AUTO_UPDATE"]);
            const muslLibrary = `/lib/libc.musl-${arch === "arm64" ? "aarch64" : "x86_64"}.so.1`;
            const musl = await resolvePath(muslLibrary).then(
                () => true,
                () => false,
            );
            const target = antigravityCliTarget(platform, arch, musl);
            if (target === null) {
                return {
                    ...plan(command, ANTIGRAVITY_MANIFESTS, parseJsonRelease),
                    lookupLatest: () => Promise.resolve(null),
                };
            }
            return plan(command, `${ANTIGRAVITY_MANIFESTS}/${target}.json`, parseJsonRelease);
        },
    };
    return resolvers[agent.type]();
}
