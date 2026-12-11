import { parsePortHandshake } from "@taskflow/shared/remote";
import { BACKEND_RESTARTABLE_ENV } from "@taskflow/shared";
import type { PortHandshake } from "@taskflow/shared";
import { app } from "electron";
import { spawn, type ChildProcess } from "child_process";
import { accessSync, constants } from "fs";
import { access, readFile, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { watchBackendRestart } from "./backend-restart";

const UI_DEV_SERVER_URL = process.env.TASKFLOW_UI_URL;

let backendProcess: ChildProcess | null = null;
let backendPort: number | null = null;
let backendToken: string | null = null;
let backendPortFile: string | null = null;
let backendStderrBuffer = "";

function delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function resolveRgPathForBackend(): string | undefined {
    const rgBinary = process.platform === "win32" ? "rg.exe" : "rg";

    if (app.isPackaged) {
        const candidate = join(process.resourcesPath, "backend", rgBinary);
        try {
            accessSync(candidate, constants.F_OK);
            return candidate;
        } catch {
            return undefined;
        }
    }

    // Non-packaged: try to find in monorepo node_modules
    const projectRoot = join(__dirname, "..", "..");
    const candidates = [
        join(
            projectRoot,
            "packages",
            "backend",
            "node_modules",
            "@vscode",
            "ripgrep",
            "bin",
            rgBinary,
        ),
        join(projectRoot, "node_modules", "@vscode", "ripgrep", "bin", rgBinary),
    ];
    for (const candidate of candidates) {
        try {
            accessSync(candidate, constants.F_OK);
            return candidate;
        } catch {
            continue;
        }
    }
    return undefined;
}

function getBackendPath(): { binary: string; args: string[] } {
    if (UI_DEV_SERVER_URL) {
        const entry = join(__dirname, "..", "..", "packages", "backend", "src", "index.ts");
        return { binary: "bun", args: ["run", entry] };
    }

    if (app.isPackaged) {
        const binaryName =
            process.platform === "win32" ? "taskflow-backend.exe" : "taskflow-backend";
        const binary = join(process.resourcesPath, "backend", binaryName);
        return { binary, args: [] };
    }

    const entry = join(__dirname, "..", "..", "packages", "backend", "dist", "index.js");
    return { binary: "bun", args: ["run", entry] };
}

async function waitForBackendHandshake(
    portFile: string,
    timeoutMs: number = 10000,
): Promise<PortHandshake> {
    const startedAt = Date.now();

    while (Date.now() - startedAt < timeoutMs) {
        try {
            await access(portFile, constants.F_OK);
            const handshake = parsePortHandshake(await readFile(portFile, "utf-8"));
            if (handshake) return handshake;
        } catch {
            // Keep polling until the backend writes a complete handshake.
        }

        if (backendProcess && backendProcess.exitCode !== null) {
            throw new Error(`Backend exited before startup (code ${backendProcess.exitCode})`);
        }

        await delay(100);
    }

    throw new Error(`Backend startup timeout after ${timeoutMs}ms`);
}

async function cleanupBackendArtifacts(): Promise<void> {
    if (!backendPortFile) return;

    await rm(backendPortFile, { force: true });
    backendPortFile = null;
}

/** `onRestart` runs when the backend exits asking to be restarted. */
async function startBackend(
    devBranch: string | null,
    onRestart: () => void,
): Promise<PortHandshake> {
    backendPortFile = join(tmpdir(), `taskflow-port-${process.pid}-${Date.now()}`);

    const { binary, args } = getBackendPath();
    const rgPath = resolveRgPathForBackend();

    const { CLAUDECODE: _cc, CLAUDE_CODE_ENTRYPOINT: _cce, ...safeEnv } = process.env;

    backendProcess = spawn(binary, args, {
        stdio: ["ignore", "pipe", "pipe"],
        env: {
            ...safeEnv,
            ...(UI_DEV_SERVER_URL
                ? {
                      TASKFLOW_UI_ORIGINS: [
                          safeEnv.TASKFLOW_UI_ORIGINS,
                          new URL(UI_DEV_SERVER_URL).origin,
                      ]
                          .filter(Boolean)
                          .join(","),
                  }
                : {}),
            TASKFLOW_PORT_FILE: backendPortFile,
            [BACKEND_RESTARTABLE_ENV]: "1",
            ...(devBranch ? { TASKFLOW_DEV_BRANCH: devBranch } : {}),
            ...(rgPath ? { TASKFLOW_RG_PATH: rgPath } : {}),
        },
    });

    watchBackendRestart(backendProcess, onRestart);

    backendProcess.stdout?.on("data", (data: Buffer) => {
        console.log("[backend]", data.toString().trim());
    });

    backendProcess.stderr?.on("data", (data: Buffer) => {
        const text = data.toString().trim();
        console.error("[backend error]", text);
        backendStderrBuffer += text + "\n";
    });

    return Promise.race([
        waitForBackendHandshake(backendPortFile),
        new Promise<never>((_, reject) => {
            backendProcess?.once("error", reject);
        }),
        new Promise<never>((_, reject) => {
            backendProcess?.once("exit", (code) => {
                reject(new Error(`Backend exited before startup (code ${code ?? "unknown"})`));
            });
        }),
    ]);
}

function getBackendPort(): number | null {
    return backendPort;
}

function setBackendPort(port: number): void {
    backendPort = port;
}

function setBackendToken(token: string): void {
    backendToken = token;
}

function getBackendToken(): string | null {
    return backendToken;
}

function getBackendStderrBuffer(): string {
    return backendStderrBuffer;
}

function hasOwnedBackendProcess(): boolean {
    return (
        backendProcess !== null &&
        backendProcess.exitCode === null &&
        backendProcess.signalCode === null
    );
}

async function stopBackendGracefully(graceMs = 7000): Promise<void> {
    const proc = backendProcess;
    const port = backendPort;
    const token = backendToken;
    backendProcess = null;
    if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;

    const exited = new Promise<boolean>((resolve) => {
        if (proc.exitCode !== null || proc.signalCode !== null) {
            resolve(true);
            return;
        }
        const timer = setTimeout(() => {
            proc.removeListener("exit", onExit);
            resolve(false);
        }, graceMs);
        const onExit = () => {
            clearTimeout(timer);
            resolve(true);
        };
        proc.once("exit", onExit);
    });

    if (port && token) {
        try {
            await fetch(`http://127.0.0.1:${port}/api/system/shutdown`, {
                method: "POST",
                headers: { Authorization: `Bearer ${token}` },
                signal: AbortSignal.timeout(1500),
            });
        } catch {
            // Fall back to POSIX SIGTERM if HTTP shutdown is unreachable
            if (process.platform !== "win32") {
                try {
                    proc.kill("SIGTERM");
                } catch {
                    // Already exited
                }
            }
        }
    } else if (process.platform !== "win32") {
        try {
            proc.kill("SIGTERM");
        } catch {
            // Already exited
        }
    }

    const done = await exited;
    if (!done && proc.exitCode === null && proc.signalCode === null) {
        try {
            if (process.platform === "win32") proc.kill();
            else proc.kill("SIGKILL");
        } catch {
            // Already exited
        }
    }
}

function killBackendProcess(): void {
    if (backendProcess) {
        backendProcess.kill();
        backendProcess = null;
    }
}

function getUIDevServerURL(): string | undefined {
    return UI_DEV_SERVER_URL;
}

function getUIPath(): string {
    if (app.isPackaged) {
        return join(process.resourcesPath, "ui", "index.html");
    }
    return join(__dirname, "..", "..", "packages", "ui", "dist", "index.html");
}

export {
    startBackend,
    cleanupBackendArtifacts,
    getBackendPort,
    setBackendPort,
    setBackendToken,
    getBackendToken,
    getBackendStderrBuffer,
    hasOwnedBackendProcess,
    stopBackendGracefully,
    killBackendProcess,
    getUIDevServerURL,
    getUIPath,
};
