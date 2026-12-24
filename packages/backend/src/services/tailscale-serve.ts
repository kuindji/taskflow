// Adapted from t3code (MIT, https://github.com/pingdotgg/t3code, 33ee8713): packages/tailscale/src/tailscale.ts

import { readFile, rm } from "fs/promises";
import {
    backendBanner,
    backendHttpOrigin,
    DEFAULT_TAILSCALE_SERVE_PORT,
    type BeaconAnnounce,
    type MobileAccessSettings,
    type MobileAccessStatus,
    type TailscaleDiagnostic,
} from "@taskflow/shared";
import { buildShellPath } from "./shell-path";
import { writePrivateJsonAtomic } from "./write-file-atomic";

const TAILSCALE_STATUS_TIMEOUT_MS = 3_500;
const TAILSCALE_SERVE_TIMEOUT_MS = 10_000;
const TAILSCALE_KILL_GRACE_MS = 500;
const TAILSCALE_PROBE_TIMEOUT_MS = 2_500;
const TAILSCALE_PROBE_ATTEMPTS = 5;
const TAILSCALE_PROBE_RETRY_DELAY_MS = 1_000;
const TAILSCALE_REPAIR_INTERVAL_MS = 30_000;
const MAX_TIMED_OUT_CHECKS = 3;

export type TailscaleCliResult =
    | { ok: true; stdout: string; stderr: string }
    | { ok: false; kind: "not-installed"; error: string }
    | { ok: false; kind: "timeout"; timeoutMs: number }
    | { ok: false; kind: "exit"; exitCode: number; stdout: string; stderr: string };

export interface TailscaleProbeResult {
    ok: boolean;
    status: number;
    body: string;
}

export interface TailscaleOwnershipRecord {
    magicDnsName: string;
    servePort: number;
    targetOrigin: string;
    backendUid: string;
    updatedAt: string;
}

export interface TailscaleAuthority {
    magicDnsName: string;
    servePort: number;
    authority: string;
    origin: string;
}

export interface TailscaleProvisionalAuthority {
    magicDnsName: string;
    servePort: number;
    authority: string;
}

export interface TailscaleScheduler {
    setInterval(fn: () => void, ms: number): ReturnType<typeof setInterval>;
    clearInterval(handle: ReturnType<typeof setInterval>): void;
    sleep(ms: number): Promise<void>;
}

export interface TailscaleServeServiceDeps {
    ownershipFile: string;
    identity: Pick<BeaconAnnounce, "instanceId" | "backendUid">;
    getLocalPort?: () => number;
    runCli?: (args: readonly string[], timeoutMs: number) => Promise<TailscaleCliResult>;
    probeHttp?: (url: string, timeoutMs: number) => Promise<TailscaleProbeResult>;
    schedule?: TailscaleScheduler;
    probeAttempts?: number;
    probeRetryDelayMs?: number;
    repairIntervalMs?: number;
    onStatusChange?: (status: MobileAccessStatus) => void;
    onDeactivated?: () => void;
}

type TailscaleStderrDiagnostic =
    | "no-existing-handler"
    | "not-logged-in"
    | "not-running"
    | "permission-denied"
    | "unsupported-target"
    | "unknown";

const STDERR_DIAGNOSTIC_PATTERNS: ReadonlyArray<
    readonly [RegExp, Exclude<TailscaleStderrDiagnostic, "unknown">]
> = [
    [/handler does not exist/i, "no-existing-handler"],
    [/not logged in|logged out|needs? login/i, "not-logged-in"],
    [
        /doesn't appear to be running|tailscaled\.service not running|tailscale is stopped|tailscaled: the system cannot find the file specified|failed to connect to local tailscale[\s\S]*(connection refused|no such file or directory|cannot find the file)/i,
        "not-running",
    ],
    [/permission denied|access denied|must be root|operation not permitted/i, "permission-denied"],
    [/doesn't support connecting to remote destinations/i, "unsupported-target"],
];

function stderrDiagnosticOf(stderr: string): TailscaleStderrDiagnostic | undefined {
    if (stderr.trim().length === 0) return undefined;
    return STDERR_DIAGNOSTIC_PATTERNS.find(([pattern]) => pattern.test(stderr))?.[1] ?? "unknown";
}

function mapStderrToPublicDiagnostic(stderr: string): TailscaleDiagnostic {
    const diag = stderrDiagnosticOf(stderr);
    switch (diag) {
        case "not-running":
            return "not-running";
        case "not-logged-in":
            return "not-logged-in";
        case "permission-denied":
            return "permission-denied";
        default:
            return "unknown";
    }
}

function diagnosticMessage(diagnostic: TailscaleDiagnostic, servePort?: number): string {
    switch (diagnostic) {
        case "not-installed":
            return "Tailscale CLI was not found on PATH. Install Tailscale to enable Mobile Companion.";
        case "not-running":
            return "Tailscale is not running. Start the Tailscale app or daemon and try again.";
        case "not-logged-in":
            return "Tailscale is not signed in. Sign in to your tailnet and try again.";
        case "https-disabled":
            return "Tailscale HTTPS certificates are disabled on your tailnet. Enable HTTPS at https://login.tailscale.com/admin/dns.";
        case "permission-denied":
            return "Permission denied running `tailscale serve`. Ensure this user is allowed to manage Tailscale Serve (e.g. `sudo tailscale set --operator=$USER`).";
        case "port-conflict":
            return servePort === DEFAULT_TAILSCALE_SERVE_PORT
                ? "Tailscale HTTPS port 443 is already in use by another app or service. Choose another port such as 8443."
                : `Tailscale HTTPS port ${servePort ?? DEFAULT_TAILSCALE_SERVE_PORT} is already in use by another app or service. Choose a different port.`;
        case "probe-failed":
            return "Tailscale Serve was configured, but the HTTPS readiness probe could not reach this Taskflow backend.";
        case "unknown":
            return "Failed to configure Tailscale Serve. Check that Tailscale is running with MagicDNS and HTTPS enabled.";
    }
}

export function buildTailscaleAuthority(magicDnsName: string, servePort: number): string {
    const normalized = magicDnsName.trim().replace(/\.$/u, "").toLowerCase();
    return servePort === DEFAULT_TAILSCALE_SERVE_PORT ? normalized : `${normalized}:${servePort}`;
}

export function formatTailscaleAuthorityInfo(
    magicDnsName: string,
    servePort: number,
): TailscaleAuthority {
    const normalized = magicDnsName.trim().replace(/\.$/u, "").toLowerCase();
    const authority = buildTailscaleAuthority(normalized, servePort);
    const origin = `https://${authority}`;
    return { magicDnsName: normalized, servePort, authority, origin };
}

/** Expands a Tailscale Serve handler Proxy value the way Tailscale's `expandProxyArg` does. */
export function expandTailscaleProxy(proxy: string): string {
    if (/^\d+$/u.test(proxy)) return `http://127.0.0.1:${proxy}`;
    if (proxy.startsWith("https+insecure://")) {
        return `https://${proxy.slice("https+insecure://".length)}`;
    }
    if (/^(?:https?:\/\/|unix:)/u.test(proxy)) return proxy;
    return `http://${proxy}`;
}

/**
 * Normalizes a proxy URL into canonical `<scheme>://<host>:<port>` form so
 * IPv4 (`127.0.0.1`) and IPv6 (`[::1]` / `[0:0:0:0:0:0:0:1]`) comparisons match.
 * Returns null for Unix sockets or unparsable URLs.
 */
export function normalizeProxyOrigin(proxyOrOrigin: string): string | null {
    const expanded = expandTailscaleProxy(proxyOrOrigin.trim());
    if (expanded.startsWith("unix:")) return null;
    try {
        const parsed = new URL(expanded);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
        return parsed.origin.toLowerCase();
    } catch {
        return null;
    }
}

interface ParsedTailscaleStatus {
    backendState: string | null;
    running: boolean | null;
    magicDnsName: string | null;
    httpsServeEnabled: boolean | null;
}

export function parseTailscaleStatusJson(raw: string): ParsedTailscaleStatus | null {
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return null;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    const backendState = typeof obj.BackendState === "string" ? obj.BackendState : null;
    const self =
        typeof obj.Self === "object" && obj.Self !== null && !Array.isArray(obj.Self)
            ? (obj.Self as Record<string, unknown>)
            : null;
    const rawDns = typeof self?.DNSName === "string" ? self.DNSName.trim().replace(/\.$/u, "") : "";
    const magicDnsName = rawDns.length > 0 ? rawDns.toLowerCase() : null;
    const capMap = self?.CapMap;
    const httpsServeEnabled =
        typeof capMap === "object" && capMap !== null && !Array.isArray(capMap)
            ? Object.hasOwn(capMap, "https")
            : null;
    return {
        backendState,
        running: backendState === null ? null : backendState === "Running",
        magicDnsName,
        httpsServeEnabled,
    };
}

interface ServeWebHandler {
    Proxy?: unknown;
}

interface ServeWebSite {
    Handlers?: Record<string, ServeWebHandler>;
}

interface ServeStatusConfig {
    TCP?: Record<string, { TCPForward?: unknown; HTTP?: unknown; TerminateTLS?: unknown }>;
    Web?: Record<string, ServeWebSite>;
}

export type RootHolderClassification = "none" | "ours" | "conflict";

/**
 * Classifies the `/` handler on `servePort` from `tailscale serve status --json`.
 *
 * Returns:
 * - `"none"`: no TCP forward and no `/` web handler on `servePort`.
 * - `"ours"`: every `/` web handler on `servePort` (and at least one exists, with no TCP forward)
 *   positively matches our persisted `ownership` record (`magicDnsName` + `targetOrigin` + `servePort`
 *   + `backendUid`) and `expectedMagicDnsName`.
 * - `"conflict"`: ANY other handler (live OR dead) or unreadable JSON.
 */
export function classifyServeRootHolder(
    rawServeStatusJson: string,
    servePort: number,
    expectedMagicDnsName: string,
    ownership: TailscaleOwnershipRecord | null,
    expectedBackendUid: string,
): RootHolderClassification {
    let parsed: unknown;
    try {
        parsed = JSON.parse(rawServeStatusJson);
    } catch {
        return "conflict";
    }
    if (parsed === null) return "none";
    if (typeof parsed !== "object" || Array.isArray(parsed)) return "conflict";

    const config = parsed as ServeStatusConfig;
    const tcpEntry = config.TCP?.[String(servePort)];
    if (
        tcpEntry &&
        (tcpEntry.TCPForward !== undefined ||
            tcpEntry.HTTP === true ||
            tcpEntry.TerminateTLS !== undefined)
    ) {
        return "conflict";
    }

    const webEntries =
        config.Web && typeof config.Web === "object" ? Object.entries(config.Web) : [];
    const rootHandlers: Array<{ host: string; proxy: string | null }> = [];
    for (const [hostPort, site] of webEntries) {
        const sep = hostPort.lastIndexOf(":");
        if (sep === -1) continue;
        const portNum = Number(hostPort.slice(sep + 1));
        if (!Number.isInteger(portNum) || portNum !== servePort) continue;
        const handlers = site?.Handlers;
        if (!handlers || typeof handlers !== "object") continue;
        if (!Object.hasOwn(handlers, "/")) continue;
        const root = handlers["/"];
        const host = hostPort.slice(0, sep).trim().replace(/\.$/u, "").toLowerCase();
        const proxy = typeof root?.Proxy === "string" ? root.Proxy : null;
        rootHandlers.push({ host, proxy });
    }

    if (rootHandlers.length === 0) return "none";

    if (
        !ownership ||
        ownership.backendUid !== expectedBackendUid ||
        ownership.servePort !== servePort
    ) {
        return "conflict";
    }

    const recordedDns = ownership.magicDnsName.trim().replace(/\.$/u, "").toLowerCase();
    const expectedDns = expectedMagicDnsName.trim().replace(/\.$/u, "").toLowerCase();
    if (!recordedDns || recordedDns !== expectedDns) {
        return "conflict";
    }
    const recordedTarget = normalizeProxyOrigin(ownership.targetOrigin);
    if (!recordedTarget) {
        return "conflict";
    }

    for (const handler of rootHandlers) {
        if (handler.host !== recordedDns) return "conflict";
        if (handler.proxy === null) return "conflict";
        const handlerOrigin = normalizeProxyOrigin(handler.proxy);
        if (handlerOrigin !== recordedTarget) return "conflict";
    }

    return "ours";
}

async function defaultRunCli(
    args: readonly string[],
    timeoutMs: number,
): Promise<TailscaleCliResult> {
    const executable = process.platform === "win32" ? "tailscale.exe" : "tailscale";
    let proc: ReturnType<typeof Bun.spawn>;
    try {
        proc = Bun.spawn([executable, ...args], {
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
            env: {
                ...process.env,
                PATH: buildShellPath(),
            },
        });
    } catch (error) {
        const code =
            error && typeof error === "object" && "code" in error
                ? String((error as { code?: unknown }).code)
                : "";
        if (code === "ENOENT" || /not found|enoent/i.test(String(error))) {
            return { ok: false, kind: "not-installed", error: String(error) };
        }
        return {
            ok: false,
            kind: "exit",
            exitCode: 1,
            stdout: "",
            stderr: error instanceof Error ? error.message : String(error),
        };
    }

    let timedOut = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const timeoutTimer = setTimeout(() => {
        timedOut = true;
        try {
            proc.kill("SIGTERM");
        } catch {
            // Already exited
        }
        killTimer = setTimeout(() => {
            try {
                proc.kill("SIGKILL");
            } catch {
                // Already exited
            }
        }, TAILSCALE_KILL_GRACE_MS);
    }, timeoutMs);

    try {
        const [stdout, stderr, exitCode] = await Promise.all([
            proc.stdout && typeof proc.stdout !== "number"
                ? new Response(proc.stdout).text()
                : Promise.resolve(""),
            proc.stderr && typeof proc.stderr !== "number"
                ? new Response(proc.stderr).text()
                : Promise.resolve(""),
            proc.exited,
        ]);
        if (timedOut) {
            return { ok: false, kind: "timeout", timeoutMs };
        }
        if (exitCode !== 0) {
            return { ok: false, kind: "exit", exitCode, stdout, stderr };
        }
        return { ok: true, stdout, stderr };
    } finally {
        clearTimeout(timeoutTimer);
        if (killTimer !== undefined) clearTimeout(killTimer);
    }
}

async function defaultProbeHttp(url: string, timeoutMs: number): Promise<TailscaleProbeResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetch(url, {
            method: "GET",
            signal: controller.signal,
            redirect: "manual",
        });
        const body = await response.text();
        return { ok: response.ok, status: response.status, body };
    } catch {
        return { ok: false, status: 0, body: "" };
    } finally {
        clearTimeout(timer);
    }
}

const DEFAULT_SCHEDULER: TailscaleScheduler = {
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (handle) => clearInterval(handle),
    sleep: (ms) => Bun.sleep(ms),
};

function isValidPort(port: number): boolean {
    return Number.isInteger(port) && port >= 1 && port <= 65535;
}

export class TailscaleServeService {
    private readonly ownershipFile: string;
    private readonly identity: Pick<BeaconAnnounce, "instanceId" | "backendUid">;
    private readonly expectedBanner: string;
    private readonly getLocalPort: () => number;
    private readonly runCli: (
        args: readonly string[],
        timeoutMs: number,
    ) => Promise<TailscaleCliResult>;
    private readonly probeHttp: (url: string, timeoutMs: number) => Promise<TailscaleProbeResult>;
    private readonly schedule: TailscaleScheduler;
    private readonly probeAttempts: number;
    private readonly probeRetryDelayMs: number;
    private readonly repairIntervalMs: number;
    private readonly onStatusChange?: (status: MobileAccessStatus) => void;
    private readonly onDeactivated?: () => void;

    private queue: Promise<void> = Promise.resolve();
    private mutationEpoch = 0;
    private activeAuthority: TailscaleAuthority | null = null;
    private provisionalProbeAuthority: TailscaleProvisionalAuthority | null = null;
    private repairTimer: ReturnType<typeof setInterval> | null = null;
    private lastRequestedSettings: MobileAccessSettings | null = null;
    private desiredLocalPort: number | null = null;
    private desiredServePort: number = DEFAULT_TAILSCALE_SERVE_PORT;
    private desiredEnabled = false;
    /** Health checks in a row that got no answer in time. */
    private timedOutChecks = 0;
    private shuttingDown = false;
    private status: MobileAccessStatus = {
        enabled: false,
        state: "disabled",
        tailscalePort: DEFAULT_TAILSCALE_SERVE_PORT,
        magicDnsName: null,
        authority: null,
        origin: null,
        diagnostic: null,
        message: null,
    };

    constructor(deps: TailscaleServeServiceDeps) {
        this.ownershipFile = deps.ownershipFile;
        this.identity = deps.identity;
        this.expectedBanner = backendBanner(deps.identity);
        this.getLocalPort = deps.getLocalPort ?? (() => 0);
        this.runCli = deps.runCli ?? defaultRunCli;
        this.probeHttp = deps.probeHttp ?? defaultProbeHttp;
        this.schedule = deps.schedule ?? DEFAULT_SCHEDULER;
        this.probeAttempts = deps.probeAttempts ?? TAILSCALE_PROBE_ATTEMPTS;
        this.probeRetryDelayMs = deps.probeRetryDelayMs ?? TAILSCALE_PROBE_RETRY_DELAY_MS;
        this.repairIntervalMs = deps.repairIntervalMs ?? TAILSCALE_REPAIR_INTERVAL_MS;
        this.onStatusChange = deps.onStatusChange;
        this.onDeactivated = deps.onDeactivated;
    }

    getStatus(): MobileAccessStatus {
        return { ...this.status };
    }

    getActiveAuthority(): TailscaleAuthority | null {
        return this.activeAuthority ? { ...this.activeAuthority } : null;
    }

    getProvisionalProbeAuthority(): TailscaleProvisionalAuthority | null {
        return this.provisionalProbeAuthority ? { ...this.provisionalProbeAuthority } : null;
    }

    isActive(): boolean {
        return this.activeAuthority !== null;
    }

    private enqueue<T>(work: () => Promise<T>): Promise<T> {
        const next = this.queue.then(work, work);
        this.queue = next.then(
            () => undefined,
            () => undefined,
        );
        return next;
    }

    private updateStatus(next: MobileAccessStatus): void {
        const changed =
            this.status.enabled !== next.enabled ||
            this.status.state !== next.state ||
            this.status.tailscalePort !== next.tailscalePort ||
            this.status.magicDnsName !== next.magicDnsName ||
            this.status.authority !== next.authority ||
            this.status.origin !== next.origin ||
            this.status.diagnostic !== next.diagnostic ||
            this.status.message !== next.message;
        this.status = next;
        if (changed) {
            this.onStatusChange?.({ ...next });
        }
    }

    private clearActiveAuthority(): void {
        const wasActive = this.activeAuthority !== null;
        this.activeAuthority = null;
        this.provisionalProbeAuthority = null;
        if (wasActive) {
            this.onDeactivated?.();
        }
    }

    private deactivateAuthorityNow(): void {
        this.clearActiveAuthority();
        this.stopRepairTimer();
    }

    private stopRepairTimer(): void {
        if (this.repairTimer !== null) {
            this.schedule.clearInterval(this.repairTimer);
            this.repairTimer = null;
        }
    }

    private ensureRepairTimer(): void {
        if (this.repairTimer !== null || this.shuttingDown || !this.desiredEnabled) return;
        this.repairTimer = this.schedule.setInterval(() => {
            const epoch = this.mutationEpoch;
            void this.enqueue(() => this.runHealthCheckInternal(epoch));
        }, this.repairIntervalMs);
    }

    private startRepairTimer(): void {
        this.stopRepairTimer();
        this.ensureRepairTimer();
    }

    private async readOwnershipRecord(): Promise<TailscaleOwnershipRecord | null> {
        try {
            const raw = await readFile(this.ownershipFile, "utf-8");
            const parsed = JSON.parse(raw) as Partial<TailscaleOwnershipRecord>;
            if (
                typeof parsed.magicDnsName === "string" &&
                typeof parsed.servePort === "number" &&
                isValidPort(parsed.servePort) &&
                typeof parsed.targetOrigin === "string" &&
                typeof parsed.backendUid === "string" &&
                typeof parsed.updatedAt === "string"
            ) {
                return parsed as TailscaleOwnershipRecord;
            }
            return null;
        } catch {
            return null;
        }
    }

    private async writeOwnershipRecord(record: TailscaleOwnershipRecord): Promise<void> {
        await writePrivateJsonAtomic(this.ownershipFile, record);
    }

    private async removeOwnershipRecord(): Promise<void> {
        await rm(this.ownershipFile, { force: true }).catch(() => undefined);
    }

    private async queryTailscaleStatus(): Promise<
        | { ok: true; magicDnsName: string }
        | { ok: false; diagnostic: TailscaleDiagnostic; message: string; timedOut?: boolean }
    > {
        const res = await this.runCli(["status", "--json"], TAILSCALE_STATUS_TIMEOUT_MS);
        if (!res.ok) {
            if (res.kind === "not-installed") {
                return {
                    ok: false,
                    diagnostic: "not-installed",
                    message: diagnosticMessage("not-installed"),
                };
            }
            if (res.kind === "timeout") {
                return {
                    ok: false,
                    diagnostic: "unknown",
                    message: "Timed out querying Tailscale status.",
                    timedOut: true,
                };
            }
            const diag = mapStderrToPublicDiagnostic(res.stderr);
            return { ok: false, diagnostic: diag, message: diagnosticMessage(diag) };
        }

        const parsed = parseTailscaleStatusJson(res.stdout);
        if (!parsed) {
            return {
                ok: false,
                diagnostic: "unknown",
                message: "Could not parse `tailscale status --json` output.",
            };
        }
        if (parsed.backendState === "NeedsLogin" || parsed.backendState === "NeedsMachineAuth") {
            return {
                ok: false,
                diagnostic: "not-logged-in",
                message: diagnosticMessage("not-logged-in"),
            };
        }
        if (parsed.running === false) {
            return {
                ok: false,
                diagnostic: "not-running",
                message: diagnosticMessage("not-running"),
            };
        }
        if (parsed.httpsServeEnabled === false) {
            return {
                ok: false,
                diagnostic: "https-disabled",
                message: diagnosticMessage("https-disabled"),
            };
        }
        if (!parsed.magicDnsName) {
            return {
                ok: false,
                diagnostic: "https-disabled",
                message:
                    "Tailscale MagicDNS name is unavailable. Enable MagicDNS and HTTPS in Tailscale admin.",
            };
        }
        return { ok: true, magicDnsName: parsed.magicDnsName };
    }

    private async teardownOwnedServePort(
        record: TailscaleOwnershipRecord,
        expectedMagicDnsName?: string,
        timeoutMs: number = TAILSCALE_SERVE_TIMEOUT_MS,
    ): Promise<boolean> {
        if (record.backendUid !== this.identity.backendUid) return true;
        const serveStatus = await this.runCli(["serve", "status", "--json"], timeoutMs);
        if (!serveStatus.ok) {
            // Cannot verify ownership safely — leave Serve and ownership record untouched.
            return false;
        }
        const dnsName = expectedMagicDnsName ?? record.magicDnsName;
        const holder = classifyServeRootHolder(
            serveStatus.stdout,
            record.servePort,
            dnsName,
            record,
            this.identity.backendUid,
        );
        if (holder === "ours") {
            const offRes = await this.runCli(
                ["serve", `--https=${record.servePort}`, "--set-path=/", "off"],
                timeoutMs,
            );
            if (offRes.ok) {
                await this.removeOwnershipRecord();
                return true;
            }
            return false;
        }
        // Handler is either already gone ("none") or owned by someone else ("conflict").
        // Never remove another app's mapping, just clear our stale ownership record.
        await this.removeOwnershipRecord();
        return true;
    }

    private async probeEndpoint(origin: string, epoch: number): Promise<boolean> {
        const probeUrl = `${origin}/`;
        for (let attempt = 0; attempt < this.probeAttempts; attempt += 1) {
            if (this.shuttingDown || !this.desiredEnabled || this.mutationEpoch !== epoch) {
                return false;
            }
            const res = await this.probeHttp(probeUrl, TAILSCALE_PROBE_TIMEOUT_MS);
            if (this.shuttingDown || !this.desiredEnabled || this.mutationEpoch !== epoch) {
                return false;
            }
            if (res.ok && res.body.trim() === this.expectedBanner.trim()) {
                return true;
            }
            if (attempt + 1 < this.probeAttempts) {
                await this.schedule.sleep(this.probeRetryDelayMs);
            }
        }
        return false;
    }

    enable(
        localPort: number,
        servePort: number = DEFAULT_TAILSCALE_SERVE_PORT,
    ): Promise<MobileAccessStatus> {
        if (this.shuttingDown) return Promise.resolve(this.getStatus());
        const normalizedPort = isValidPort(servePort) ? servePort : DEFAULT_TAILSCALE_SERVE_PORT;
        this.desiredEnabled = true;
        this.desiredLocalPort = localPort;
        this.desiredServePort = normalizedPort;
        this.lastRequestedSettings = { enabled: true, tailscalePort: normalizedPort };
        const epoch = ++this.mutationEpoch;
        return this.enqueue(async () => {
            if (this.shuttingDown || this.mutationEpoch !== epoch) return this.getStatus();
            return this.enableInternal(localPort, normalizedPort, epoch);
        });
    }

    disable(): Promise<MobileAccessStatus> {
        this.desiredEnabled = false;
        this.lastRequestedSettings = {
            enabled: false,
            tailscalePort: this.desiredServePort,
        };
        const epoch = ++this.mutationEpoch;
        // Immediately clear active authority and close mobile WebSockets before queued CLI work.
        this.deactivateAuthorityNow();
        return this.enqueue(async () => {
            if (this.mutationEpoch !== epoch && this.desiredEnabled && !this.shuttingDown) {
                return this.getStatus();
            }
            return this.disableInternal();
        });
    }

    reconcile(nextSettings: MobileAccessSettings, localPort?: number): Promise<MobileAccessStatus> {
        if (this.shuttingDown) return Promise.resolve(this.getStatus());
        const normalizedPort = isValidPort(nextSettings.tailscalePort)
            ? nextSettings.tailscalePort
            : DEFAULT_TAILSCALE_SERVE_PORT;
        const normalized: MobileAccessSettings = {
            enabled: nextSettings.enabled,
            tailscalePort: normalizedPort,
        };
        if (
            this.lastRequestedSettings !== null &&
            this.lastRequestedSettings.enabled === normalized.enabled &&
            this.lastRequestedSettings.tailscalePort === normalized.tailscalePort
        ) {
            return this.enqueue(() => Promise.resolve(this.getStatus()));
        }

        this.lastRequestedSettings = normalized;
        this.desiredEnabled = normalized.enabled;
        this.desiredServePort = normalized.tailscalePort;
        const epoch = ++this.mutationEpoch;

        if (!normalized.enabled) {
            this.deactivateAuthorityNow();
            return this.enqueue(async () => {
                if (this.mutationEpoch !== epoch && this.desiredEnabled && !this.shuttingDown) {
                    return this.getStatus();
                }
                return this.disableInternal();
            });
        }

        if (this.activeAuthority !== null && this.activeAuthority.servePort !== normalizedPort) {
            this.deactivateAuthorityNow();
        }
        const port = localPort ?? this.desiredLocalPort ?? this.getLocalPort();
        this.desiredLocalPort = port;
        return this.enqueue(async () => {
            if (this.shuttingDown || this.mutationEpoch !== epoch) return this.getStatus();
            return this.enableInternal(port, normalized.tailscalePort, epoch);
        });
    }

    shutdown(budgetMs = 1_500): Promise<void> {
        this.shuttingDown = true;
        this.desiredEnabled = false;
        this.mutationEpoch += 1;
        this.deactivateAuthorityNow();
        const deadline = Date.now() + budgetMs;
        const teardownPromise = this.enqueue(async () => {
            this.deactivateAuthorityNow();
            const record = await this.readOwnershipRecord();
            if (record) {
                const remaining = Math.max(100, deadline - Date.now());
                await this.teardownOwnedServePort(record, undefined, remaining);
            }
            this.updateStatus({
                enabled: false,
                state: "disabled",
                tailscalePort: this.desiredServePort,
                magicDnsName: null,
                authority: null,
                origin: null,
                diagnostic: null,
                message: null,
            });
        });

        let timer: ReturnType<typeof setTimeout> | undefined;
        return Promise.race([
            teardownPromise,
            new Promise<void>((resolve) => {
                timer = setTimeout(resolve, budgetMs);
            }),
        ]).finally(() => {
            if (timer !== undefined) clearTimeout(timer);
        });
    }

    private isStaleEpoch(epoch: number): boolean {
        return this.shuttingDown || !this.desiredEnabled || this.mutationEpoch !== epoch;
    }

    private async enableInternal(
        localPort: number,
        servePort: number,
        epoch: number,
    ): Promise<MobileAccessStatus> {
        if (this.isStaleEpoch(epoch)) return this.getStatus();

        const previousRecord = await this.readOwnershipRecord();
        const switchingPort =
            (this.activeAuthority !== null && this.activeAuthority.servePort !== servePort) ||
            (previousRecord !== null &&
                previousRecord.backendUid === this.identity.backendUid &&
                previousRecord.servePort !== servePort);

        if (switchingPort) {
            this.deactivateAuthorityNow();
            if (
                previousRecord !== null &&
                previousRecord.backendUid === this.identity.backendUid &&
                previousRecord.servePort !== servePort
            ) {
                const tornDown = await this.teardownOwnedServePort(previousRecord);
                if (!tornDown) {
                    if (this.isStaleEpoch(epoch)) return this.getStatus();
                    this.ensureRepairTimer();
                    this.updateStatus({
                        enabled: true,
                        state: "error",
                        tailscalePort: servePort,
                        magicDnsName: previousRecord.magicDnsName,
                        authority: null,
                        origin: null,
                        diagnostic: "unknown",
                        message: `Could not tear down previous Tailscale Serve mapping on port ${previousRecord.servePort} before switching ports.`,
                    });
                    return this.getStatus();
                }
            }
        }

        if (this.isStaleEpoch(epoch)) return this.getStatus();

        this.updateStatus({
            enabled: true,
            state: "starting",
            tailscalePort: servePort,
            magicDnsName: this.activeAuthority?.magicDnsName ?? null,
            authority: this.activeAuthority?.authority ?? null,
            origin: this.activeAuthority?.origin ?? null,
            diagnostic: null,
            message: null,
        });

        const tsStatus = await this.queryTailscaleStatus();
        if (this.isStaleEpoch(epoch)) return this.getStatus();
        if (!tsStatus.ok) {
            this.clearActiveAuthority();
            if (tsStatus.diagnostic === "not-installed") {
                this.stopRepairTimer();
            } else {
                this.ensureRepairTimer();
            }
            this.updateStatus({
                enabled: true,
                state: "error",
                tailscalePort: servePort,
                magicDnsName: null,
                authority: null,
                origin: null,
                diagnostic: tsStatus.diagnostic,
                message: tsStatus.message,
            });
            return this.getStatus();
        }

        const { magicDnsName } = tsStatus;
        const authorityInfo = formatTailscaleAuthorityInfo(magicDnsName, servePort);
        const currentRecord = await this.readOwnershipRecord();

        // Check existing Serve mappings on servePort before touching anything.
        const serveStatus = await this.runCli(
            ["serve", "status", "--json"],
            TAILSCALE_SERVE_TIMEOUT_MS,
        );
        if (this.isStaleEpoch(epoch)) return this.getStatus();
        if (!serveStatus.ok) {
            this.clearActiveAuthority();
            const diag: TailscaleDiagnostic =
                serveStatus.kind === "not-installed"
                    ? "not-installed"
                    : serveStatus.kind === "exit"
                      ? mapStderrToPublicDiagnostic(serveStatus.stderr)
                      : "unknown";
            if (diag === "not-installed") {
                this.stopRepairTimer();
            } else {
                this.ensureRepairTimer();
            }
            this.updateStatus({
                enabled: true,
                state: "error",
                tailscalePort: servePort,
                magicDnsName,
                authority: null,
                origin: null,
                diagnostic: diag,
                message: diagnosticMessage(diag, servePort),
            });
            return this.getStatus();
        }

        const holder = classifyServeRootHolder(
            serveStatus.stdout,
            servePort,
            magicDnsName,
            currentRecord,
            this.identity.backendUid,
        );
        if (holder === "conflict") {
            this.clearActiveAuthority();
            this.ensureRepairTimer();
            this.updateStatus({
                enabled: true,
                state: "error",
                tailscalePort: servePort,
                magicDnsName,
                authority: null,
                origin: null,
                diagnostic: "port-conflict",
                message: diagnosticMessage("port-conflict", servePort),
            });
            return this.getStatus();
        }

        const targetOrigin = backendHttpOrigin(localPort);

        // Step 1: Admit ONLY non-upgrade GET / on this exact authority during probe.
        this.provisionalProbeAuthority = {
            magicDnsName,
            servePort,
            authority: authorityInfo.authority,
        };

        // Step 2: Configure tailscale serve and persist explicit ownership record.
        const serveRes = await this.runCli(
            ["serve", "--bg", `--https=${servePort}`, targetOrigin],
            TAILSCALE_SERVE_TIMEOUT_MS,
        );
        if (!serveRes.ok) {
            this.provisionalProbeAuthority = null;
            if (this.isStaleEpoch(epoch)) return this.getStatus();
            this.clearActiveAuthority();
            const diag: TailscaleDiagnostic =
                serveRes.kind === "not-installed"
                    ? "not-installed"
                    : serveRes.kind === "exit"
                      ? mapStderrToPublicDiagnostic(serveRes.stderr)
                      : "unknown";
            if (diag === "not-installed") {
                this.stopRepairTimer();
            } else {
                this.ensureRepairTimer();
            }
            this.updateStatus({
                enabled: true,
                state: "error",
                tailscalePort: servePort,
                magicDnsName,
                authority: null,
                origin: null,
                diagnostic: diag,
                message: diagnosticMessage(diag, servePort),
            });
            return this.getStatus();
        }

        const ownershipRecord: TailscaleOwnershipRecord = {
            magicDnsName,
            servePort,
            targetOrigin,
            backendUid: this.identity.backendUid,
            updatedAt: new Date().toISOString(),
        };
        await this.writeOwnershipRecord(ownershipRecord);

        if (this.isStaleEpoch(epoch)) {
            this.provisionalProbeAuthority = null;
            await this.teardownOwnedServePort(ownershipRecord, magicDnsName);
            return this.getStatus();
        }

        // Step 3: Probe https://<authority>/ against backendBanner(identity).
        const probeOk = await this.probeEndpoint(authorityInfo.origin, epoch);
        this.provisionalProbeAuthority = null;

        if (this.isStaleEpoch(epoch)) {
            await this.teardownOwnedServePort(ownershipRecord, magicDnsName);
            return this.getStatus();
        }

        if (!probeOk) {
            await this.teardownOwnedServePort(ownershipRecord, magicDnsName);
            this.clearActiveAuthority();
            this.ensureRepairTimer();
            this.updateStatus({
                enabled: true,
                state: "error",
                tailscalePort: servePort,
                magicDnsName,
                authority: null,
                origin: null,
                diagnostic: "probe-failed",
                message: diagnosticMessage("probe-failed", servePort),
            });
            return this.getStatus();
        }

        // Step 4: Promote to active authority and start 30-second health/repair timer.
        this.activeAuthority = authorityInfo;
        this.startRepairTimer();
        this.updateStatus({
            enabled: true,
            state: "active",
            tailscalePort: servePort,
            magicDnsName,
            authority: authorityInfo.authority,
            origin: authorityInfo.origin,
            diagnostic: null,
            message: null,
        });
        return this.getStatus();
    }

    private async disableInternal(): Promise<MobileAccessStatus> {
        this.deactivateAuthorityNow();
        const record = await this.readOwnershipRecord();
        if (record) {
            await this.teardownOwnedServePort(record);
        }
        this.updateStatus({
            enabled: false,
            state: "disabled",
            tailscalePort: this.desiredServePort,
            magicDnsName: null,
            authority: null,
            origin: null,
            diagnostic: null,
            message: null,
        });
        return this.getStatus();
    }

    /** A slow answer says that the machine is busy, not that phones can't reach it. */
    private toleratesTimeout(): boolean {
        this.timedOutChecks += 1;
        return this.activeAuthority !== null && this.timedOutChecks < MAX_TIMED_OUT_CHECKS;
    }

    private async runHealthCheckInternal(epoch: number): Promise<void> {
        if (this.isStaleEpoch(epoch) || this.desiredLocalPort === null) {
            return;
        }
        const servePort = this.desiredServePort;
        const localPort = this.desiredLocalPort;

        const tsStatus = await this.queryTailscaleStatus();
        if (this.isStaleEpoch(epoch)) return;
        if (!tsStatus.ok) {
            if (tsStatus.timedOut && this.toleratesTimeout()) return;
            this.clearActiveAuthority();
            if (tsStatus.diagnostic === "not-installed") {
                this.stopRepairTimer();
            }
            this.updateStatus({
                enabled: true,
                state: "error",
                tailscalePort: servePort,
                magicDnsName: null,
                authority: null,
                origin: null,
                diagnostic: tsStatus.diagnostic,
                message: tsStatus.message,
            });
            return;
        }

        const priorRecord = await this.readOwnershipRecord();
        if (
            priorRecord !== null &&
            priorRecord.backendUid === this.identity.backendUid &&
            priorRecord.servePort !== servePort
        ) {
            const tornDown = await this.teardownOwnedServePort(priorRecord);
            if (!tornDown || this.isStaleEpoch(epoch)) return;
        }

        const serveStatus = await this.runCli(
            ["serve", "status", "--json"],
            TAILSCALE_SERVE_TIMEOUT_MS,
        );
        if (this.isStaleEpoch(epoch)) return;
        if (!serveStatus.ok) {
            if (serveStatus.kind === "timeout" && this.toleratesTimeout()) return;
            const diag: TailscaleDiagnostic =
                serveStatus.kind === "not-installed"
                    ? "not-installed"
                    : serveStatus.kind === "exit"
                      ? mapStderrToPublicDiagnostic(serveStatus.stderr)
                      : "unknown";
            this.clearActiveAuthority();
            if (diag === "not-installed") {
                this.stopRepairTimer();
            }
            this.updateStatus({
                enabled: true,
                state: "error",
                tailscalePort: servePort,
                magicDnsName: tsStatus.magicDnsName,
                authority: null,
                origin: null,
                diagnostic: diag,
                message: diagnosticMessage(diag, servePort),
            });
            return;
        }

        this.timedOutChecks = 0;
        const record = await this.readOwnershipRecord();
        const holder = classifyServeRootHolder(
            serveStatus.stdout,
            servePort,
            tsStatus.magicDnsName,
            record,
            this.identity.backendUid,
        );

        if (holder === "conflict") {
            this.clearActiveAuthority();
            this.updateStatus({
                enabled: true,
                state: "error",
                tailscalePort: servePort,
                magicDnsName: tsStatus.magicDnsName,
                authority: null,
                origin: null,
                diagnostic: "port-conflict",
                message: diagnosticMessage("port-conflict", servePort),
            });
            return;
        }

        const targetOrigin = backendHttpOrigin(localPort);
        const expectedAuthority = formatTailscaleAuthorityInfo(tsStatus.magicDnsName, servePort);
        const authorityChanged =
            this.activeAuthority === null ||
            this.activeAuthority.authority !== expectedAuthority.authority;
        const needsRepair =
            holder === "none" ||
            authorityChanged ||
            (record !== null &&
                normalizeProxyOrigin(record.targetOrigin) !== normalizeProxyOrigin(targetOrigin));

        if (!needsRepair) return;

        // Repair ONLY "none" or "ours" (already excluded "conflict" above).
        // Set provisional probe authority whenever activeAuthority is null OR the MagicDNS
        // authority changed so checkRequest admits GET / on the new authority during probe.
        if (authorityChanged) {
            this.provisionalProbeAuthority = {
                magicDnsName: tsStatus.magicDnsName,
                servePort,
                authority: expectedAuthority.authority,
            };
        }

        const serveRes = await this.runCli(
            ["serve", "--bg", `--https=${servePort}`, targetOrigin],
            TAILSCALE_SERVE_TIMEOUT_MS,
        );
        if (!serveRes.ok) {
            this.provisionalProbeAuthority = null;
            if (this.isStaleEpoch(epoch)) return;
            const diag: TailscaleDiagnostic =
                serveRes.kind === "not-installed"
                    ? "not-installed"
                    : serveRes.kind === "exit"
                      ? mapStderrToPublicDiagnostic(serveRes.stderr)
                      : "unknown";
            if (diag === "not-installed") {
                this.stopRepairTimer();
            }
            this.clearActiveAuthority();
            this.updateStatus({
                enabled: true,
                state: "error",
                tailscalePort: servePort,
                magicDnsName: tsStatus.magicDnsName,
                authority: null,
                origin: null,
                diagnostic: diag,
                message: diagnosticMessage(diag, servePort),
            });
            return;
        }

        const ownershipRecord: TailscaleOwnershipRecord = {
            magicDnsName: tsStatus.magicDnsName,
            servePort,
            targetOrigin,
            backendUid: this.identity.backendUid,
            updatedAt: new Date().toISOString(),
        };
        await this.writeOwnershipRecord(ownershipRecord);

        if (this.isStaleEpoch(epoch)) {
            this.provisionalProbeAuthority = null;
            await this.teardownOwnedServePort(ownershipRecord, tsStatus.magicDnsName);
            return;
        }

        const probeOk = await this.probeEndpoint(expectedAuthority.origin, epoch);
        this.provisionalProbeAuthority = null;

        if (this.isStaleEpoch(epoch)) {
            await this.teardownOwnedServePort(ownershipRecord, tsStatus.magicDnsName);
            return;
        }

        if (!probeOk) {
            await this.teardownOwnedServePort(ownershipRecord, tsStatus.magicDnsName);
            this.clearActiveAuthority();
            this.updateStatus({
                enabled: true,
                state: "error",
                tailscalePort: servePort,
                magicDnsName: tsStatus.magicDnsName,
                authority: null,
                origin: null,
                diagnostic: "probe-failed",
                message: diagnosticMessage("probe-failed", servePort),
            });
            return;
        }

        if (
            this.activeAuthority !== null &&
            this.activeAuthority.authority !== expectedAuthority.authority
        ) {
            // Authority renamed: disconnect old-origin mobile sockets before promoting new authority.
            this.clearActiveAuthority();
        }
        this.activeAuthority = expectedAuthority;
        this.updateStatus({
            enabled: true,
            state: "active",
            tailscalePort: servePort,
            magicDnsName: tsStatus.magicDnsName,
            authority: expectedAuthority.authority,
            origin: expectedAuthority.origin,
            diagnostic: null,
            message: null,
        });
    }
}
