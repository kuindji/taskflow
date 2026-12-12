import { describe, expect, test } from "bun:test";
import {
    isWindowsClaudeLauncherShimPath,
    resolveClaudeLaunchDescriptor,
} from "../claude-executable";

describe("claude-executable", () => {
    test("resolves POSIX native claude binary", () => {
        const descriptor = resolveClaudeLaunchDescriptor({
            platform: "darwin",
            pathEnv: "/usr/local/bin:/opt/homebrew/bin",
            which: (cmd) => (cmd === "claude" ? "/opt/homebrew/bin/claude" : null),
        });

        expect(descriptor).toEqual({
            kind: "native",
            executablePath: "/opt/homebrew/bin/claude",
        });
    });

    test("resolves Windows .cmd shim to native claude.exe next to shim", () => {
        const shim = "C:\\Users\\dev\\AppData\\Roaming\\npm\\claude.cmd";
        const nativeExe =
            "C:\\Users\\dev\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe";

        const descriptor = resolveClaudeLaunchDescriptor({
            platform: "win32",
            pathEnv: "C:\\Users\\dev\\AppData\\Roaming\\npm",
            which: (cmd) => (cmd === "claude" ? shim : null),
            isFile: (filePath) => filePath === nativeExe,
        });

        expect(descriptor).toEqual({
            kind: "native",
            executablePath: nativeExe,
        });
    });

    test("resolves Windows pnpm .cmd shim to native claude.exe via launcher target", () => {
        const shim = "C:\\Users\\dev\\AppData\\Local\\pnpm\\claude.cmd";
        const nativeExe =
            "C:\\Users\\dev\\AppData\\Local\\global\\v11\\abc123\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe";

        const descriptor = resolveClaudeLaunchDescriptor({
            platform: "win32",
            pathEnv: "C:\\Users\\dev\\AppData\\Local\\pnpm",
            which: (cmd) => (cmd === "claude" ? shim : null),
            isFile: (filePath) => filePath === nativeExe,
            readFileText: () =>
                '@ECHO off\r\n@"%~dp0\\..\\global\\v11\\abc123\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"  %*\r\n',
        });

        expect(descriptor).toEqual({
            kind: "native",
            executablePath: nativeExe,
        });
    });

    test("resolves Windows .cmd shim to cli.js with node runtime", () => {
        const shim = "C:\\Users\\dev\\AppData\\Roaming\\npm\\claude.cmd";
        const cliJs =
            "C:\\Users\\dev\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js";
        const nodeExe = "C:\\Program Files\\nodejs\\node.exe";

        const descriptor = resolveClaudeLaunchDescriptor({
            platform: "win32",
            pathEnv: "C:\\Users\\dev\\AppData\\Roaming\\npm;C:\\Program Files\\nodejs",
            which: (cmd) => {
                if (cmd === "claude") return shim;
                if (cmd === "node") return nodeExe;
                return null;
            },
            isFile: (filePath) => filePath === cliJs,
        });

        expect(descriptor).toEqual({
            kind: "js",
            scriptPath: cliJs,
            runtimeName: "node",
            runtimePath: nodeExe,
        });
    });

    test("falls back to bun runtime when cli.js is resolved and node is absent", () => {
        const shim = "C:\\Users\\dev\\AppData\\Roaming\\npm\\claude.cmd";
        const cliJs =
            "C:\\Users\\dev\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js";
        const bunExe = "C:\\Users\\dev\\.bun\\bin\\bun.exe";

        const descriptor = resolveClaudeLaunchDescriptor({
            platform: "win32",
            pathEnv: "C:\\Users\\dev\\AppData\\Roaming\\npm;C:\\Users\\dev\\.bun\\bin",
            which: (cmd) => {
                if (cmd === "claude") return shim;
                if (cmd === "bun") return bunExe;
                return null;
            },
            isFile: (filePath) => filePath === cliJs,
        });

        expect(descriptor).toEqual({
            kind: "js",
            scriptPath: cliJs,
            runtimeName: "bun",
            runtimePath: bunExe,
        });
    });

    test("throws actionable error when cli.js has neither node nor bun on PATH", () => {
        const shim = "C:\\Users\\dev\\AppData\\Roaming\\npm\\claude.cmd";
        const cliJs =
            "C:\\Users\\dev\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js";

        expect(() =>
            resolveClaudeLaunchDescriptor({
                platform: "win32",
                pathEnv: "C:\\Users\\dev\\AppData\\Roaming\\npm",
                which: (cmd) => (cmd === "claude" ? shim : null),
                isFile: (filePath) => filePath === cliJs,
            }),
        ).toThrow(/neither "node" nor "bun"/);
    });

    test("throws actionable error when claude is missing from PATH", () => {
        expect(() =>
            resolveClaudeLaunchDescriptor({
                platform: "darwin",
                pathEnv: "/usr/bin",
                which: () => null,
            }),
        ).toThrow(/not found on PATH/);
    });

    test("throws actionable error when Windows shim cannot be unwrapped", () => {
        const shim = "C:\\tools\\claude.ps1";

        expect(isWindowsClaudeLauncherShimPath(shim)).toBe(true);
        expect(() =>
            resolveClaudeLaunchDescriptor({
                platform: "win32",
                pathEnv: "C:\\tools",
                which: (cmd) => (cmd === "claude" ? shim : null),
                isFile: () => false,
                readFileText: () => "# unknown wrapper",
            }),
        ).toThrow(/Windows launcher shim/);
    });
});
