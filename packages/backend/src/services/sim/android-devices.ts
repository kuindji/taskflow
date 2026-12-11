import type { SimDeviceInfo } from "@taskflow/shared";
import { accessSync, constants as fsConstants } from "fs";
import { createServer } from "net";
import { homedir } from "os";
import { join } from "path";
import { defaultRunSubprocess, type RunSubprocess } from "./ios-devices";
import { SimTabInputError, SimUnavailableError } from "./types";

function isExecutable(filePath: string): boolean {
    try {
        accessSync(filePath, process.platform === "win32" ? fsConstants.F_OK : fsConstants.X_OK);
        return true;
    } catch {
        return false;
    }
}

function sdkRoots(): string[] {
    const roots: string[] = [];
    for (const envVar of [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT]) {
        if (envVar && envVar.trim()) roots.push(envVar.trim());
    }
    const home = homedir();
    if (process.platform === "darwin") {
        roots.push(
            "/opt/homebrew/share/android-commandlinetools",
            "/usr/local/share/android-commandlinetools",
            join(home, "Library", "Android", "sdk"),
        );
    } else if (process.platform === "win32") {
        const localAppData = process.env.LOCALAPPDATA ?? join(home, "AppData", "Local");
        roots.push(join(localAppData, "Android", "Sdk"));
    } else {
        roots.push(join(home, "Android", "Sdk"));
    }
    return roots;
}

export function resolveAndroidBinary(
    name: "emulator" | "adb",
    opts?: { which?: (bin: string) => string | null; exists?: (path: string) => boolean },
): string | null {
    const whichFn = opts?.which ?? ((bin) => Bun.which(bin));
    const exists = opts?.exists ?? isExecutable;
    const ext = process.platform === "win32" ? ".exe" : "";
    const fromPath = whichFn(name);
    if (fromPath) return fromPath;

    const subdir = name === "emulator" ? "emulator" : "platform-tools";
    for (const root of sdkRoots()) {
        const candidate = join(root, subdir, `${name}${ext}`);
        if (exists(candidate)) return candidate;
    }
    return null;
}

export function parseAdbEmulatorSerials(adbOutput: string): string[] {
    const serials: string[] = [];
    for (const line of adbOutput.split(/\r?\n/)) {
        const match = /^(emulator-\d+)\s+(device|offline|bootloader)/.exec(line.trim());
        if (match) serials.push(match[1]);
    }
    return serials;
}

export async function listRunningAndroidAvds(
    run: RunSubprocess = defaultRunSubprocess,
    adbBin: string | null = resolveAndroidBinary("adb"),
): Promise<{ serials: Set<string>; avdNames: Set<string> }> {
    const serials = new Set<string>();
    const avdNames = new Set<string>();
    if (!adbBin) return { serials, avdNames };

    try {
        const devicesRes = await run([adbBin, "devices"], { timeoutMs: 5000 });
        if (devicesRes.exitCode !== 0) return { serials, avdNames };
        const found = parseAdbEmulatorSerials(devicesRes.stdout);
        for (const s of found) serials.add(s);

        await Promise.all(
            found.map(async (serial) => {
                try {
                    const nameRes = await run([adbBin, "-s", serial, "emu", "avd", "name"], {
                        timeoutMs: 3000,
                    });
                    if (nameRes.exitCode === 0) {
                        const firstLine = nameRes.stdout
                            .split(/\r?\n/)
                            .map((l) => l.trim())
                            .find((l) => l.length > 0 && l !== "OK");
                        if (firstLine) avdNames.add(firstLine);
                    }
                } catch {
                    // Ignore transiently unreachable emulator
                }
            }),
        );
    } catch {
        // adb unavailable
    }
    return { serials, avdNames };
}

export async function listAndroidDevices(
    run: RunSubprocess = defaultRunSubprocess,
    bins?: { emulator?: string | null; adb?: string | null },
): Promise<SimDeviceInfo[]> {
    const emulatorBin = bins ? (bins.emulator ?? null) : resolveAndroidBinary("emulator");
    if (!emulatorBin) return [];
    const adbBin = bins ? (bins.adb ?? null) : resolveAndroidBinary("adb");

    try {
        const res = await run([emulatorBin, "-list-avds"], { timeoutMs: 10_000 });
        if (res.exitCode !== 0) return [];
        const avds = res.stdout
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter((line) => line.length > 0 && !line.startsWith("INFO") && !line.startsWith("WARNING"));
        const { avdNames } = await listRunningAndroidAvds(run, adbBin);
        return avds.map((avd) => ({
            platform: "android",
            id: avd,
            name: avd,
            state: avdNames.has(avd) ? "booted" : "shutdown",
        }));
    } catch {
        return [];
    }
}

export async function resolveAndroidDevice(
    query: string,
    run: RunSubprocess = defaultRunSubprocess,
    bins?: { emulator?: string | null; adb?: string | null },
): Promise<SimDeviceInfo> {
    const emulatorBin = bins ? (bins.emulator ?? null) : resolveAndroidBinary("emulator");
    if (!emulatorBin) {
        throw new SimUnavailableError("Android Emulator binary not found on PATH or ANDROID_HOME");
    }
    const trimmed = query.trim();
    if (!trimmed) throw new SimTabInputError("Missing Android AVD name");
    const devices = await listAndroidDevices(run, {
        emulator: emulatorBin,
        adb: bins ? bins.adb : resolveAndroidBinary("adb"),
    });
    const exact = devices.find((d) => d.id === trimmed);
    if (exact) return exact;
    const ci = devices.find((d) => d.id.toLowerCase() === trimmed.toLowerCase());
    if (ci) return ci;
    throw new SimTabInputError(
        `Android AVD "${trimmed}" not found${devices.length > 0 ? `. Available: ${devices.map((d) => d.id).join(", ")}` : ""}`,
    );
}

export interface PortReservation {
    consolePort: number;
    adbPort: number;
    grpcPort: number;
    release(): void;
}

export type PortProbe = (port: number) => Promise<boolean>;

export function defaultIsPortFree(port: number): Promise<boolean> {
    return new Promise((resolve) => {
        const srv = createServer();
        srv.unref();
        srv.once("error", () => resolve(false));
        srv.listen(port, "127.0.0.1", () => {
            srv.close(() => resolve(true));
        });
    });
}

export function allocateEphemeralPort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const srv = createServer();
        srv.unref();
        srv.once("error", reject);
        srv.listen(0, "127.0.0.1", () => {
            const addr = srv.address();
            const port = typeof addr === "object" && addr ? addr.port : 0;
            srv.close(() => {
                if (port > 0) resolve(port);
                else reject(new Error("Could not allocate ephemeral port"));
            });
        });
    });
}

export class AndroidPortPool {
    private readonly reserved = new Set<number>();
    private allocChain: Promise<unknown> = Promise.resolve();

    constructor(
        private readonly isPortFree: PortProbe = defaultIsPortFree,
        private readonly pickGrpcPort: () => Promise<number> = allocateEphemeralPort,
    ) {}

    allocate(busySerials: ReadonlySet<string> = new Set()): Promise<PortReservation> {
        const next = this.allocChain.then(() => this.allocateExclusive(busySerials));
        this.allocChain = next.catch(() => {});
        return next;
    }

    private async allocateExclusive(busySerials: ReadonlySet<string>): Promise<PortReservation> {
        let consolePort = -1;
        for (let p = 5554; p <= 5584; p += 2) {
            if (this.reserved.has(p) || this.reserved.has(p + 1)) continue;
            if (busySerials.has(`emulator-${p}`)) continue;
            if ((await this.isPortFree(p)) && (await this.isPortFree(p + 1))) {
                consolePort = p;
                break;
            }
        }
        if (consolePort === -1) {
            throw new SimUnavailableError("No free Android Emulator console ports (5554-5584)");
        }
        this.reserved.add(consolePort);
        this.reserved.add(consolePort + 1);

        let grpcPort = -1;
        try {
            for (let attempt = 0; attempt < 20; attempt++) {
                const candidate = await this.pickGrpcPort();
                if (!this.reserved.has(candidate) && (await this.isPortFree(candidate))) {
                    grpcPort = candidate;
                    break;
                }
            }
            if (grpcPort === -1) {
                throw new SimUnavailableError("No free loopback port available for Android gRPC");
            }
            this.reserved.add(grpcPort);
        } catch (err) {
            this.reserved.delete(consolePort);
            this.reserved.delete(consolePort + 1);
            throw err;
        }

        let released = false;
        const adbPort = consolePort + 1;
        return {
            consolePort,
            adbPort,
            grpcPort,
            release: () => {
                if (released) return;
                released = true;
                this.reserved.delete(consolePort);
                this.reserved.delete(adbPort);
                this.reserved.delete(grpcPort);
            },
        };
    }

    isReserved(port: number): boolean {
        return this.reserved.has(port);
    }
}

export function defaultAndroidDiscoveryDirs(): string[] {
    const dirs: string[] = [];
    const home = homedir();
    if (process.platform === "darwin") {
        dirs.push(join(home, "Library", "Caches", "TemporaryItems", "avd", "running"));
    } else if (process.platform === "win32") {
        const localAppData = process.env.LOCALAPPDATA ?? join(home, "AppData", "Local");
        dirs.push(join(localAppData, "Temp", "avd", "running"));
    } else {
        const xdg = process.env.XDG_RUNTIME_DIR;
        if (xdg) dirs.push(join(xdg, "avd", "running"));
        dirs.push(join("/tmp", `android-${process.env.USER ?? ""}`, "avd", "running"));
    }
    return dirs;
}
