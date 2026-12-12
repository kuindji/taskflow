// Adapted from t3code (MIT, https://github.com/pingdotgg/t3code, 33ee8713): apps/server/src/provider/Drivers/ClaudeExecutable.ts
import { readFileSync, statSync } from "fs";
import { extname, win32 } from "path";
import { buildShellPath } from "../shell-path";

/** Node 20.12+ cannot spawn Windows launcher scripts without a shell; the SDK cannot use these as executables. */
const WINDOWS_SHIM_EXTENSIONS: ReadonlySet<string> = new Set([".cmd", ".bat", ".ps1"]);

/** Extensions the Claude Agent SDK treats as JavaScript entry points rather than native binaries. */
const JS_ENTRY_EXTENSIONS: ReadonlySet<string> = new Set([".js", ".mjs", ".tsx", ".ts", ".jsx"]);

/**
 * npm: new packages provide bin/claude.exe; older ones need a JavaScript runtime for cli.js.
 * WinGet: Links\claude.cmd forwards to the package's native executable under ..\Packages.
 */
const PACKAGE_ENTRY_CANDIDATES = [
    ["node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe"],
    ["node_modules", "@anthropic-ai", "claude-code", "cli.js"],
    ["..", "Packages", "Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe", "claude.exe"],
] as const;

/**
 * pnpm installs global packages under a content-hashed directory, so only its launcher
 * records where the package lives, e.g.:
 *   `@"%~dp0\..\global\v11\<hash>\node_modules\...\claude.exe"  %*`
 *   `@node "%~dp0\..\global\v11\<hash>\node_modules\...\cli.js"  %*`
 *   `& "$basedir/../global/v11/<hash>/node_modules/.../claude.exe" $args`
 */
const CMD_NATIVE_LAUNCHER_TARGET = /^@"%~dp0\\([^"%\r\n]+)"[ \t]+%\*[ \t]*\r?$/m;
const CMD_RUNTIME_LAUNCHER_TARGET =
    /^[ \t]*@?(?:"[^"]*"|node|bun)[ \t]+"%~dp0\\([^"%\r\n]+)"[ \t]+%\*[ \t]*\r?$/im;
const PS1_LAUNCHER_TARGET =
    /^[ \t]*&[ \t]+(?:"[^"]*"[ \t]+)?"\$basedir[\\/]([^"$\r\n]+)"[ \t]+\$args[ \t]*\r?$/im;

const CLAUDE_PACKAGE_TARGET_SUFFIXES = [
    "\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe",
    "\\node_modules\\@anthropic-ai\\claude-code\\cli.js",
] as const;

export type ClaudeLaunchDescriptor =
    | {
          kind: "native";
          executablePath: string;
      }
    | {
          kind: "js";
          scriptPath: string;
          runtimeName: "node" | "bun";
          runtimePath: string;
      };

export interface ResolveClaudeExecutableDeps {
    platform?: NodeJS.Platform;
    pathEnv?: string;
    which?: (command: string, pathEnv: string) => string | null;
    isFile?: (filePath: string) => boolean;
    readFileText?: (filePath: string) => string;
}

export function isWindowsClaudeLauncherShimPath(filePath: string): boolean {
    return WINDOWS_SHIM_EXTENSIONS.has(win32.extname(filePath).toLowerCase());
}

function isJsEntryPath(filePath: string, platform: NodeJS.Platform): boolean {
    const extension =
        platform === "win32"
            ? win32.extname(filePath).toLowerCase()
            : extname(filePath).toLowerCase();
    return JS_ENTRY_EXTENSIONS.has(extension);
}

function isExistingFile(filePath: string): boolean {
    try {
        return statSync(filePath).isFile();
    } catch {
        return false;
    }
}

function readLauncherTarget(
    shimPath: string,
    readFileText: (filePath: string) => string,
): string | undefined {
    let contents: string;
    try {
        contents = readFileText(shimPath);
    } catch {
        return undefined;
    }
    const target =
        CMD_NATIVE_LAUNCHER_TARGET.exec(contents)?.[1] ??
        CMD_RUNTIME_LAUNCHER_TARGET.exec(contents)?.[1] ??
        PS1_LAUNCHER_TARGET.exec(contents)?.[1];
    if (target === undefined) return undefined;
    const executable = win32.join(win32.dirname(shimPath), target.replace(/\//g, "\\"));
    const lower = executable.toLowerCase();
    return CLAUDE_PACKAGE_TARGET_SUFFIXES.some((suffix) => lower.endsWith(suffix))
        ? executable
        : undefined;
}

function resolveWindowsShimTarget(
    shimPath: string,
    isFile: (filePath: string) => boolean,
    readFileText: (filePath: string) => string,
): string | undefined {
    const shimDirectory = win32.dirname(shimPath);
    for (const entrySegments of PACKAGE_ENTRY_CANDIDATES) {
        const candidate = win32.join(shimDirectory, ...entrySegments);
        if (isFile(candidate)) {
            return candidate;
        }
    }
    const launcherTarget = readLauncherTarget(shimPath, readFileText);
    if (launcherTarget !== undefined && isFile(launcherTarget)) {
        return launcherTarget;
    }
    return undefined;
}

export function resolveClaudeLaunchDescriptor(
    deps: ResolveClaudeExecutableDeps = {},
): ClaudeLaunchDescriptor {
    const platform = deps.platform ?? process.platform;
    const pathEnv = deps.pathEnv ?? buildShellPath();
    const which = deps.which ?? ((command, path) => Bun.which(command, { PATH: path }));
    const isFile = deps.isFile ?? isExistingFile;
    const readFileText = deps.readFileText ?? ((filePath) => readFileSync(filePath, "utf8"));

    const resolved = which("claude", pathEnv);
    if (!resolved) {
        throw new Error(
            'Claude CLI executable ("claude") was not found on PATH. Install Claude Code and make sure it is available on PATH.',
        );
    }

    let targetPath = resolved;
    if (platform === "win32" && isWindowsClaudeLauncherShimPath(resolved)) {
        const unwrapped = resolveWindowsShimTarget(resolved, isFile, readFileText);
        if (!unwrapped) {
            throw new Error(
                `Claude CLI resolved to Windows launcher shim "${resolved}", but no underlying claude.exe or cli.js entry point was found next to it.`,
            );
        }
        targetPath = unwrapped;
    }

    if (isJsEntryPath(targetPath, platform)) {
        const nodePath = which("node", pathEnv);
        if (nodePath) {
            return {
                kind: "js",
                scriptPath: targetPath,
                runtimeName: "node",
                runtimePath: nodePath,
            };
        }
        const bunPath = which("bun", pathEnv);
        if (bunPath) {
            return {
                kind: "js",
                scriptPath: targetPath,
                runtimeName: "bun",
                runtimePath: bunPath,
            };
        }
        throw new Error(
            `Claude CLI resolved to JavaScript entry point "${targetPath}", but neither "node" nor "bun" was found on PATH.`,
        );
    }

    return {
        kind: "native",
        executablePath: targetPath,
    };
}
