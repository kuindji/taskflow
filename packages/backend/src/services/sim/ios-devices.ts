import type { SimDeviceInfo } from "@taskflow/shared";
import { accessSync, constants as fsConstants } from "fs";
import { dirname, join } from "path";
import { stopProbeTree } from "../cli-probe";
import { isWindows } from "../platform";
import { SimTabInputError, SimUnavailableError } from "./types";

interface SimctlDevice {
    udid?: unknown;
    name?: unknown;
    state?: unknown;
    isAvailable?: unknown;
}

interface SimctlListJson {
    devices?: Record<string, SimctlDevice[]>;
}

export interface RunSubprocessResult {
    exitCode: number;
    stdout: string;
    stderr: string;
}

export type RunSubprocess = (
    cmd: string[],
    opts?: { timeoutMs?: number },
) => Promise<RunSubprocessResult>;

function readStreamCancellable(stream: ReadableStream<Uint8Array>): {
    text: Promise<string>;
    cancel: () => Promise<void>;
} {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    const text = (async () => {
        const chunks: string[] = [];
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                if (value) chunks.push(decoder.decode(value, { stream: true }));
            }
            chunks.push(decoder.decode());
            return chunks.join("");
        } finally {
            reader.releaseLock();
        }
    })();
    return {
        text,
        cancel: () => reader.cancel().catch(() => undefined),
    };
}

export async function defaultRunSubprocess(
    cmd: string[],
    opts?: { timeoutMs?: number },
): Promise<RunSubprocessResult> {
    const proc = Bun.spawn(cmd, {
        stdout: "pipe",
        stderr: "pipe",
        detached: !isWindows(),
    });
    const stdoutReader = readStreamCancellable(proc.stdout);
    const stderrReader = readStreamCancellable(proc.stderr);
    const completed = Promise.all([stdoutReader.text, stderrReader.text, proc.exited]).then(
        ([stdout, stderr, exitCode]) => ({ stdout, stderr, exitCode }),
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        if (!opts?.timeoutMs || opts.timeoutMs <= 0) {
            return await completed;
        }
        const timeout = new Promise<"timeout">((resolve) => {
            timer = setTimeout(() => resolve("timeout"), opts.timeoutMs);
            timer.unref?.();
        });
        const outcome = await Promise.race([completed, timeout]);
        if (outcome === "timeout") {
            completed.catch(() => undefined);
            void stdoutReader.cancel();
            void stderrReader.cancel();
            // Stop the entire process tree only on timeout so a successful command
            // (e.g. `adb` auto-starting its daemon) never kills shared background servers.
            await stopProbeTree(proc);
            return {
                exitCode: 124,
                stdout: "",
                stderr: `Command timed out after ${opts.timeoutMs}ms`,
            };
        }
        return outcome;
    } finally {
        if (timer) clearTimeout(timer);
    }
}

function formatRuntimeLabel(runtimeKey: string): string {
    const suffix = runtimeKey.replace(/^com\.apple\.CoreSimulator\.SimRuntime\./, "");
    const parts = suffix.split("-");
    if (parts.length >= 2) {
        return `${parts[0]} ${parts.slice(1).join(".")}`;
    }
    return suffix;
}

export function parseSimctlDevicesJson(raw: string): SimDeviceInfo[] {
    let parsed: SimctlListJson;
    try {
        parsed = JSON.parse(raw) as SimctlListJson;
    } catch {
        return [];
    }
    const devicesMap = parsed.devices;
    if (!devicesMap || typeof devicesMap !== "object") return [];
    const results: SimDeviceInfo[] = [];
    for (const [runtimeKey, list] of Object.entries(devicesMap)) {
        if (!Array.isArray(list)) continue;
        const runtime = formatRuntimeLabel(runtimeKey);
        for (const item of list) {
            if (!item || typeof item !== "object") continue;
            if (item.isAvailable === false) continue;
            if (typeof item.udid !== "string" || typeof item.name !== "string") continue;
            const state =
                typeof item.state === "string" && item.state.toLowerCase() === "booted"
                    ? "booted"
                    : "shutdown";
            results.push({
                platform: "ios",
                id: item.udid,
                name: item.name,
                runtime,
                state,
            });
        }
    }
    return results;
}

export async function listIosDevices(
    run: RunSubprocess = defaultRunSubprocess,
    platform: NodeJS.Platform = process.platform,
): Promise<SimDeviceInfo[]> {
    if (platform !== "darwin") return [];
    try {
        const res = await run(["xcrun", "simctl", "list", "devices", "available", "-j"], {
            timeoutMs: 10_000,
        });
        if (res.exitCode !== 0) return [];
        return parseSimctlDevicesJson(res.stdout);
    } catch {
        return [];
    }
}

export function matchIosDevice(devices: readonly SimDeviceInfo[], query: string): SimDeviceInfo {
    const trimmed = query.trim();
    if (!trimmed) {
        throw new SimTabInputError("Missing iOS simulator UDID or name");
    }
    const lower = trimmed.toLowerCase();
    const byId = devices.find((d) => d.id.toLowerCase() === lower);
    if (byId) return byId;

    const byName = devices.filter((d) => d.name.toLowerCase() === lower);
    if (byName.length === 1) return byName[0];
    if (byName.length > 1) {
        const choices = byName
            .map((d) => `${d.name} (${d.runtime ?? "unknown"}, ${d.id})`)
            .join("; ");
        throw new SimTabInputError(
            `Ambiguous iOS simulator name "${trimmed}". Specify a UDID instead: ${choices}`,
        );
    }
    throw new SimTabInputError(`iOS simulator "${trimmed}" not found`);
}

export async function resolveIosDevice(
    query: string,
    run: RunSubprocess = defaultRunSubprocess,
    platform: NodeJS.Platform = process.platform,
): Promise<SimDeviceInfo> {
    if (platform !== "darwin") {
        throw new SimUnavailableError("iOS Simulators are only available on macOS");
    }
    const devices = await listIosDevices(run, platform);
    return matchIosDevice(devices, query);
}

function isExecutable(filePath: string): boolean {
    try {
        accessSync(filePath, fsConstants.X_OK);
        return true;
    } catch {
        return false;
    }
}

export function resolveIosHelperPath(
    options: {
        execPath?: string;
        moduleDir?: string;
        arch?: string;
        exists?: (path: string) => boolean;
    } = {},
): string {
    const execPath = options.execPath ?? process.execPath;
    const moduleDir = options.moduleDir ?? import.meta.dir;
    const arch = options.arch ?? process.arch;
    const exists = options.exists ?? isExecutable;

    const candidates = [
        // Packaged Electron app: backend/taskflow-sim-ios next to backend/taskflow-backend
        join(dirname(execPath), "taskflow-sim-ios"),
        // Dev build from packages/backend/src/services/sim -> packages/backend/dist/taskflow-sim-ios
        join(moduleDir, "..", "..", "..", "dist", "taskflow-sim-ios"),
        join(moduleDir, "..", "..", "..", "dist", arch, "taskflow-sim-ios"),
        // Bundled JS dist/index.js -> dist/taskflow-sim-ios
        join(moduleDir, "taskflow-sim-ios"),
    ];

    for (const candidate of candidates) {
        if (exists(candidate)) return candidate;
    }

    throw new SimUnavailableError(
        `iOS simulator helper binary "taskflow-sim-ios" not found. Run "bun run build:sim-ios" in packages/backend.`,
    );
}
