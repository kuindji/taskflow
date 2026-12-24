import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { existsSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { backendBanner, type TailscaleDiagnostic } from "@taskflow/shared";
import {
    classifyServeRootHolder,
    TailscaleServeService,
    type TailscaleCliResult,
    type TailscaleOwnershipRecord,
    type TailscaleProbeResult,
    type TailscaleScheduler,
} from "../tailscale-serve";
import { createServer } from "../../ws/server";
import { Router } from "../../ws/router";
import { checkRequest, parseUiOrigins, type AuthContext } from "../../ws/auth";

const IDENTITY = { instanceId: "main", backendUid: "uid-abcdef0123456789abcdef01234567" };
const MAGIC_DNS = "studio.tail1234.ts.net";
const MASTER_TOKEN = "T".repeat(43);

function runningStatusJson(opts?: {
    dnsName?: string;
    https?: boolean;
    backendState?: string;
}): string {
    return JSON.stringify({
        BackendState: opts?.backendState ?? "Running",
        Self: {
            DNSName: opts?.dnsName ?? `${MAGIC_DNS}.`,
            CapMap: opts?.https === false ? {} : { https: [] },
        },
    });
}

function serveStatusWebJson(
    entries: Array<{ host: string; port: number; proxy: string; mount?: string }>,
): string {
    const Web: Record<string, { Handlers: Record<string, { Proxy: string }> }> = {};
    for (const entry of entries) {
        const key = `${entry.host}:${entry.port}`;
        Web[key] ??= { Handlers: {} };
        Web[key].Handlers[entry.mount ?? "/"] = { Proxy: entry.proxy };
    }
    return JSON.stringify({ Web });
}

function createFakeScheduler(): {
    scheduler: TailscaleScheduler;
    triggerInterval(): void;
    activeIntervalCount(): number;
} {
    let nextId = 1;
    const callbacks = new Map<number, () => void>();
    return {
        scheduler: {
            setInterval(fn) {
                const id = nextId++;
                callbacks.set(id, fn);
                return id as unknown as ReturnType<typeof setInterval>;
            },
            clearInterval(handle) {
                callbacks.delete(handle as unknown as number);
            },
            async sleep() {
                // Immediate in unit tests
            },
        },
        triggerInterval() {
            for (const fn of [...callbacks.values()]) fn();
        },
        activeIntervalCount() {
            return callbacks.size;
        },
    };
}

describe("TailscaleServeService", () => {
    let tempDir: string;
    let ownershipFile: string;
    let stopServer: (() => void) | null = null;
    const originalHost = process.env.TASKFLOW_HOST;

    beforeEach(async () => {
        tempDir = await mkdtemp(join(tmpdir(), "taskflow-ts-serve-"));
        ownershipFile = join(tempDir, "tailscale-serve-main.json");
    });

    afterEach(async () => {
        stopServer?.();
        stopServer = null;
        if (originalHost === undefined) delete process.env.TASKFLOW_HOST;
        else process.env.TASKFLOW_HOST = originalHost;
        await rm(tempDir, { recursive: true, force: true });
    });

    async function startRealBackendWithTailscale(serviceRef: {
        current?: TailscaleServeService;
    }): Promise<{ port: number; auth: AuthContext }> {
        const auth: AuthContext = {
            token: MASTER_TOKEN,
            allowedOrigins: parseUiOrigins(undefined),
            tailscale: {
                getActiveAuthority: () => serviceRef.current?.getActiveAuthority() ?? null,
                getProvisionalProbeAuthority: () =>
                    serviceRef.current?.getProvisionalProbeAuthority() ?? null,
            },
        };
        const router = new Router();
        const server = createServer(router, 0, undefined, undefined, auth, IDENTITY);
        const started = await server.start();
        stopServer = started.stop;
        return { port: started.port, auth };
    }

    for (const servePort of [443, 8443] as const) {
        test(`enables over real checkRequest / HTTP fetch boundary on port ${servePort} using provisional probe authority`, async () => {
            const serviceRef: { current?: TailscaleServeService } = {};
            const { port, auth } = await startRealBackendWithTailscale(serviceRef);

            const cliCalls: string[][] = [];
            let currentServeJson = "null";
            let sawNonRootRejectedDuringProbe = false;
            let sawWrongPortRejectedDuringProbe = false;

            const fakeSchedule = createFakeScheduler();
            const service = new TailscaleServeService({
                ownershipFile,
                identity: IDENTITY,
                getLocalPort: () => port,
                schedule: fakeSchedule.scheduler,
                runCli: async (args): Promise<TailscaleCliResult> => {
                    cliCalls.push([...args]);
                    if (args[0] === "status") {
                        return { ok: true, stdout: runningStatusJson(), stderr: "" };
                    }
                    if (args[0] === "serve" && args[1] === "status") {
                        return { ok: true, stdout: currentServeJson, stderr: "" };
                    }
                    if (args[0] === "serve" && args[1] === "--bg") {
                        const target = args[3];
                        currentServeJson = serveStatusWebJson([
                            { host: MAGIC_DNS, port: servePort, proxy: target },
                        ]);
                        return { ok: true, stdout: "", stderr: "" };
                    }
                    return { ok: true, stdout: "", stderr: "" };
                },
                probeHttp: async (probeUrl): Promise<TailscaleProbeResult> => {
                    const parsed = new URL(probeUrl);
                    const hostHeader = parsed.host; // exact authority (host or host:8443)

                    // During probe: non-root paths and wrong ports MUST be rejected by checkRequest
                    const nonRootReq = new Request(`http://127.0.0.1:${port}/mobile/`, {
                        headers: { Host: hostHeader },
                    });
                    const nonRootVerdict = checkRequest(nonRootReq, new URL(nonRootReq.url), auth);
                    sawNonRootRejectedDuringProbe =
                        !nonRootVerdict.ok && nonRootVerdict.reason === "host";

                    const wrongPortHost =
                        servePort === 443 ? `${MAGIC_DNS}:8443` : `${MAGIC_DNS}:443`;
                    const wrongPortReq = new Request(`http://127.0.0.1:${port}/`, {
                        headers: { Host: wrongPortHost },
                    });
                    const wrongPortVerdict = checkRequest(
                        wrongPortReq,
                        new URL(wrongPortReq.url),
                        auth,
                    );
                    sawWrongPortRejectedDuringProbe =
                        !wrongPortVerdict.ok && wrongPortVerdict.reason === "host";

                    // Simulate Tailscale Serve forwarding GET / to our real loopback server with Host: <authority>
                    const res = await fetch(`http://127.0.0.1:${port}/`, {
                        headers: { Host: hostHeader },
                    });
                    return { ok: res.ok, status: res.status, body: await res.text() };
                },
            });
            serviceRef.current = service;

            const status = await service.enable(port, servePort);
            const expectedAuthority = servePort === 443 ? MAGIC_DNS : `${MAGIC_DNS}:${servePort}`;
            expect(sawNonRootRejectedDuringProbe).toBe(true);
            expect(sawWrongPortRejectedDuringProbe).toBe(true);
            expect(service.getProvisionalProbeAuthority()).toBeNull();
            expect(status).toEqual({
                enabled: true,
                state: "active",
                tailscalePort: servePort,
                magicDnsName: MAGIC_DNS,
                authority: expectedAuthority,
                origin: `https://${expectedAuthority}`,
                diagnostic: null,
                message: null,
            });

            // Ownership file persisted with exact targetOrigin
            const record = JSON.parse(
                await readFile(ownershipFile, "utf-8"),
            ) as TailscaleOwnershipRecord;
            expect(record.magicDnsName).toBe(MAGIC_DNS);
            expect(record.servePort).toBe(servePort);
            expect(record.targetOrigin).toBe(`http://127.0.0.1:${port}`);
            expect(record.backendUid).toBe(IDENTITY.backendUid);

            // After promotion, the pair exchange on the exact authority is admitted as mobile-public
            const mobileReq = new Request(`http://127.0.0.1:${port}/api/mobile/pair/exchange`, {
                method: "POST",
                headers: { Host: expectedAuthority },
            });
            expect(checkRequest(mobileReq, new URL(mobileReq.url), auth)).toEqual({
                ok: true,
                kind: "mobile-public",
            });

            // Verify CLI args included --bg --https=<servePort> http://127.0.0.1:<port>
            expect(cliCalls).toContainEqual([
                "serve",
                "--bg",
                `--https=${servePort}`,
                `http://127.0.0.1:${port}`,
            ]);
            expect(fakeSchedule.activeIntervalCount()).toBe(1);
        });
    }

    test("reports not-installed, not-running, not-logged-in, https-disabled, and permission-denied diagnostics", async () => {
        const cases: Array<{
            name: string;
            runCli: (args: readonly string[]) => Promise<TailscaleCliResult>;
            expected: TailscaleDiagnostic;
        }> = [
            {
                name: "not-installed",
                runCli: async () => ({ ok: false, kind: "not-installed", error: "ENOENT" }),
                expected: "not-installed",
            },
            {
                name: "not-running",
                runCli: async () => ({
                    ok: true,
                    stdout: runningStatusJson({ backendState: "Stopped" }),
                    stderr: "",
                }),
                expected: "not-running",
            },
            {
                name: "not-logged-in",
                runCli: async () => ({
                    ok: true,
                    stdout: runningStatusJson({ backendState: "NeedsLogin" }),
                    stderr: "",
                }),
                expected: "not-logged-in",
            },
            {
                name: "https-disabled",
                runCli: async () => ({
                    ok: true,
                    stdout: runningStatusJson({ https: false }),
                    stderr: "",
                }),
                expected: "https-disabled",
            },
            {
                name: "permission-denied",
                runCli: async (args) => {
                    if (args[0] === "status") {
                        return { ok: true, stdout: runningStatusJson(), stderr: "" };
                    }
                    if (args[0] === "serve" && args[1] === "status") {
                        return { ok: true, stdout: "null", stderr: "" };
                    }
                    return {
                        ok: false,
                        kind: "exit",
                        exitCode: 1,
                        stdout: "",
                        stderr: "Access denied: serve config denied; must be root or operator",
                    };
                },
                expected: "permission-denied",
            },
        ];

        for (const c of cases) {
            const service = new TailscaleServeService({
                ownershipFile,
                identity: IDENTITY,
                schedule: createFakeScheduler().scheduler,
                runCli: c.runCli,
            });
            const status = await service.enable(4321, 443);
            expect(status.state).toBe("error");
            expect(status.diagnostic).toBe(c.expected);
            expect(service.isActive()).toBe(false);
        }
    });

    test("refuses BOTH unknown live AND unknown dead Serve mappings on servePort (never silently hijacks)", async () => {
        // Start a real listener for the "live" unknown app, and pick an unbound port for the "dead" unknown app
        const dummy = Bun.serve({
            port: 0,
            hostname: "127.0.0.1",
            fetch: () => new Response("other"),
        });
        const liveOtherPort = dummy.port ?? 0;
        const deadOtherPort = 59_991;
        try {
            for (const otherPort of [liveOtherPort, deadOtherPort]) {
                const cliCalls: string[][] = [];
                const service = new TailscaleServeService({
                    ownershipFile,
                    identity: IDENTITY,
                    schedule: createFakeScheduler().scheduler,
                    runCli: async (args) => {
                        cliCalls.push([...args]);
                        if (args[0] === "status") {
                            return { ok: true, stdout: runningStatusJson(), stderr: "" };
                        }
                        if (args[0] === "serve" && args[1] === "status") {
                            return {
                                ok: true,
                                stdout: serveStatusWebJson([
                                    {
                                        host: MAGIC_DNS,
                                        port: 443,
                                        proxy: `http://127.0.0.1:${otherPort}`,
                                    },
                                ]),
                                stderr: "",
                            };
                        }
                        return { ok: true, stdout: "", stderr: "" };
                    },
                });
                const status = await service.enable(4321, 443);
                expect(status.state).toBe("error");
                expect(status.diagnostic).toBe("port-conflict");
                expect(cliCalls.some((c) => c[1] === "--bg")).toBe(false);
                expect(existsSync(ownershipFile)).toBe(false);
            }
        } finally {
            void dummy.stop();
        }
    });

    test("takes over recorded prior Taskflow run after restart (matching ownership file) and supports IPv6 [::1]", async () => {
        process.env.TASKFLOW_HOST = "::1";
        // Simulate prior Taskflow crash leaving ownership file + stale serve route on old ephemeral port
        const priorRecord: TailscaleOwnershipRecord = {
            magicDnsName: MAGIC_DNS,
            servePort: 443,
            targetOrigin: "http://[::1]:50111",
            backendUid: IDENTITY.backendUid,
            updatedAt: "2026-12-12T00:00:00.000Z",
        };
        await writeFile(ownershipFile, JSON.stringify(priorRecord));

        const cliCalls: string[][] = [];
        const service = new TailscaleServeService({
            ownershipFile,
            identity: IDENTITY,
            schedule: createFakeScheduler().scheduler,
            runCli: async (args) => {
                cliCalls.push([...args]);
                if (args[0] === "status") {
                    return { ok: true, stdout: runningStatusJson(), stderr: "" };
                }
                if (args[0] === "serve" && args[1] === "status") {
                    // Use non-canonical IPv6 form to also verify canonical normalization
                    return {
                        ok: true,
                        stdout: serveStatusWebJson([
                            {
                                host: MAGIC_DNS,
                                port: 443,
                                proxy: "http://[0:0:0:0:0:0:0:1]:50111",
                            },
                        ]),
                        stderr: "",
                    };
                }
                return { ok: true, stdout: "", stderr: "" };
            },
            probeHttp: async () => ({ ok: true, status: 200, body: backendBanner(IDENTITY) }),
        });

        const status = await service.enable(50222, 443);
        expect(status.state).toBe("active");
        expect(cliCalls).toContainEqual(["serve", "--bg", "--https=443", "http://[::1]:50222"]);

        const updated = JSON.parse(
            await readFile(ownershipFile, "utf-8"),
        ) as TailscaleOwnershipRecord;
        expect(updated.targetOrigin).toBe("http://[::1]:50222");
    });

    test("rolls back Serve mapping and ownership file when probe fails", async () => {
        const cliCalls: string[][] = [];
        let serveJson = "null";
        let probeCount = 0;
        const service = new TailscaleServeService({
            ownershipFile,
            identity: IDENTITY,
            schedule: createFakeScheduler().scheduler,
            probeAttempts: 3,
            runCli: async (args) => {
                cliCalls.push([...args]);
                if (args[0] === "status") {
                    return { ok: true, stdout: runningStatusJson(), stderr: "" };
                }
                if (args[0] === "serve" && args[1] === "status") {
                    return { ok: true, stdout: serveJson, stderr: "" };
                }
                if (args[0] === "serve" && args[1] === "--bg") {
                    serveJson = serveStatusWebJson([
                        { host: MAGIC_DNS, port: 8443, proxy: args[3] },
                    ]);
                    return { ok: true, stdout: "", stderr: "" };
                }
                if (args[0] === "serve" && args[3] === "off") {
                    serveJson = "null";
                    return { ok: true, stdout: "", stderr: "" };
                }
                return { ok: true, stdout: "", stderr: "" };
            },
            probeHttp: async () => {
                probeCount += 1;
                return { ok: true, status: 200, body: "wrong-backend-banner" };
            },
        });

        const status = await service.enable(4321, 8443);
        expect(probeCount).toBe(3);
        expect(status.state).toBe("error");
        expect(status.diagnostic).toBe("probe-failed");
        expect(service.getProvisionalProbeAuthority()).toBeNull();
        expect(service.getActiveAuthority()).toBeNull();
        expect(cliCalls).toContainEqual(["serve", "--https=8443", "--set-path=/", "off"]);
        expect(existsSync(ownershipFile)).toBe(false);
    });

    test("tears down recorded old port before configuring new port on port switch", async () => {
        const cliCalls: string[][] = [];
        let deactivatedCount = 0;
        let serveEntries: Array<{ host: string; port: number; proxy: string }> = [];

        const service = new TailscaleServeService({
            ownershipFile,
            identity: IDENTITY,
            getLocalPort: () => 4321,
            schedule: createFakeScheduler().scheduler,
            onDeactivated: () => {
                deactivatedCount += 1;
            },
            runCli: async (args) => {
                cliCalls.push([...args]);
                if (args[0] === "status") {
                    return { ok: true, stdout: runningStatusJson(), stderr: "" };
                }
                if (args[0] === "serve" && args[1] === "status") {
                    return {
                        ok: true,
                        stdout: serveEntries.length ? serveStatusWebJson(serveEntries) : "null",
                        stderr: "",
                    };
                }
                if (args[0] === "serve" && args[1] === "--bg") {
                    const p = Number(args[2].replace("--https=", ""));
                    serveEntries = [
                        ...serveEntries.filter((e) => e.port !== p),
                        { host: MAGIC_DNS, port: p, proxy: args[3] },
                    ];
                    return { ok: true, stdout: "", stderr: "" };
                }
                if (args[0] === "serve" && args[3] === "off") {
                    const p = Number(args[1].replace("--https=", ""));
                    serveEntries = serveEntries.filter((e) => e.port !== p);
                    return { ok: true, stdout: "", stderr: "" };
                }
                return { ok: true, stdout: "", stderr: "" };
            },
            probeHttp: async () => ({ ok: true, status: 200, body: backendBanner(IDENTITY) }),
        });

        expect((await service.reconcile({ enabled: true, tailscalePort: 443 })).state).toBe(
            "active",
        );

        // Idempotent reconcile: unchanged settings must NOT call CLI again
        const callsBeforeNoop = cliCalls.length;
        await service.reconcile({ enabled: true, tailscalePort: 443 });
        expect(cliCalls.length).toBe(callsBeforeNoop);

        // Switch to port 8443
        const switched = await service.reconcile({ enabled: true, tailscalePort: 8443 });
        expect(switched.state).toBe("active");
        expect(switched.tailscalePort).toBe(8443);
        expect(switched.authority).toBe(`${MAGIC_DNS}:8443`);
        expect(deactivatedCount).toBe(1);

        const offIdx = cliCalls.findIndex(
            (c) => c.join(" ") === "serve --https=443 --set-path=/ off",
        );
        const bg8443Idx = cliCalls.findIndex(
            (c) => c.join(" ") === "serve --bg --https=8443 http://127.0.0.1:4321",
        );
        expect(offIdx).toBeGreaterThan(-1);
        expect(bg8443Idx).toBeGreaterThan(offIdx);
    });

    test("scoped teardown removes mapping ONLY when / still positively matches our recorded mapping", async () => {
        let serveJson = "null";
        const cliCalls: string[][] = [];
        let deactivated = 0;

        const service = new TailscaleServeService({
            ownershipFile,
            identity: IDENTITY,
            schedule: createFakeScheduler().scheduler,
            onDeactivated: () => {
                deactivated += 1;
            },
            runCli: async (args) => {
                cliCalls.push([...args]);
                if (args[0] === "status") {
                    return { ok: true, stdout: runningStatusJson(), stderr: "" };
                }
                if (args[0] === "serve" && args[1] === "status") {
                    return { ok: true, stdout: serveJson, stderr: "" };
                }
                if (args[0] === "serve" && args[1] === "--bg") {
                    serveJson = serveStatusWebJson([
                        { host: MAGIC_DNS, port: 443, proxy: args[3] },
                    ]);
                    return { ok: true, stdout: "", stderr: "" };
                }
                return { ok: true, stdout: "", stderr: "" };
            },
            probeHttp: async () => ({ ok: true, status: 200, body: backendBanner(IDENTITY) }),
        });

        await service.enable(4321, 443);

        // External app overwrites port 443 behind our back
        serveJson = serveStatusWebJson([
            { host: MAGIC_DNS, port: 443, proxy: "http://127.0.0.1:9999" },
        ]);

        await service.disable();
        expect(deactivated).toBe(1);
        expect(service.isActive()).toBe(false);
        expect(cliCalls.some((c) => c.includes("off"))).toBe(false);
        expect(existsSync(ownershipFile)).toBe(false);
    });

    test("30s health/repair timer repairs dropped route ('none') and deactivates without overwriting on 'conflict'", async () => {
        let serveJson = "null";
        const cliCalls: string[][] = [];
        let deactivated = 0;
        const fakeSchedule = createFakeScheduler();

        const service = new TailscaleServeService({
            ownershipFile,
            identity: IDENTITY,
            schedule: fakeSchedule.scheduler,
            onDeactivated: () => {
                deactivated += 1;
            },
            runCli: async (args) => {
                cliCalls.push([...args]);
                if (args[0] === "status") {
                    return { ok: true, stdout: runningStatusJson(), stderr: "" };
                }
                if (args[0] === "serve" && args[1] === "status") {
                    return { ok: true, stdout: serveJson, stderr: "" };
                }
                if (args[0] === "serve" && args[1] === "--bg") {
                    serveJson = serveStatusWebJson([
                        { host: MAGIC_DNS, port: 443, proxy: args[3] },
                    ]);
                    return { ok: true, stdout: "", stderr: "" };
                }
                return { ok: true, stdout: "", stderr: "" };
            },
            probeHttp: async () => ({ ok: true, status: 200, body: backendBanner(IDENTITY) }),
        });

        await service.enable(4321, 443);

        // Route gets wiped -> timer should repair it
        serveJson = "null";
        const bgCountBefore = cliCalls.filter((c) => c[1] === "--bg").length;
        fakeSchedule.triggerInterval();
        await service.reconcile({ enabled: true, tailscalePort: 443 }); // drain queue
        expect(cliCalls.filter((c) => c[1] === "--bg").length).toBe(bgCountBefore + 1);
        expect(service.isActive()).toBe(true);

        // Route gets hijacked by another service -> timer MUST NOT overwrite and MUST deactivate
        serveJson = serveStatusWebJson([
            { host: MAGIC_DNS, port: 443, proxy: "http://127.0.0.1:7777" },
        ]);
        const bgCountBeforeConflict = cliCalls.filter((c) => c[1] === "--bg").length;
        fakeSchedule.triggerInterval();
        await service.reconcile({ enabled: true, tailscalePort: 443 }); // drain queue
        expect(cliCalls.filter((c) => c[1] === "--bg").length).toBe(bgCountBeforeConflict);
        expect(service.isActive()).toBe(false);
        expect(service.getStatus().diagnostic).toBe("port-conflict");
        expect(deactivated).toBe(1);
    });

    test("a health check that times out disconnects the phones only when it keeps happening", async () => {
        let serveJson = "null";
        let slow: "status" | "serve" | null = null;
        let calls = 0;
        let deactivated = 0;
        const fakeSchedule = createFakeScheduler();
        const service = new TailscaleServeService({
            ownershipFile,
            identity: IDENTITY,
            schedule: fakeSchedule.scheduler,
            onDeactivated: () => {
                deactivated += 1;
            },
            runCli: async (args, timeoutMs) => {
                calls += 1;
                if (args[0] === slow && args[1] !== "--bg") {
                    return { ok: false, kind: "timeout", timeoutMs };
                }
                if (args[0] === "status") {
                    return { ok: true, stdout: runningStatusJson(), stderr: "" };
                }
                if (args[1] === "status") return { ok: true, stdout: serveJson, stderr: "" };
                if (args[1] === "--bg") {
                    serveJson = serveStatusWebJson([
                        { host: MAGIC_DNS, port: 443, proxy: args[3] },
                    ]);
                }
                return { ok: true, stdout: "", stderr: "" };
            },
            probeHttp: async () => ({ ok: true, status: 200, body: backendBanner(IDENTITY) }),
        });
        await service.enable(4321, 443);
        const check = async () => {
            const expected = calls + (slow === "status" ? 1 : 2);
            fakeSchedule.triggerInterval();
            while (calls < expected) await Bun.sleep(1);
            await Bun.sleep(1);
        };

        for (const command of ["status", "serve"] as const) {
            slow = command;
            await check();
            await check();
            expect(service.isActive()).toBe(true);
            slow = null;
            await check();
        }
        expect(deactivated).toBe(0);
        expect(service.getStatus().state).toBe("active");

        slow = "status";
        for (let i = 0; i < 3; i += 1) await check();
        expect(service.isActive()).toBe(false);
        expect(deactivated).toBe(1);
    });

    test("classifyServeRootHolder treats TCP forward, HTTP, and TerminateTLS as conflict, while allowing HTTPS web serve", () => {
        const record: TailscaleOwnershipRecord = {
            magicDnsName: MAGIC_DNS,
            servePort: 443,
            targetOrigin: "http://127.0.0.1:4321",
            backendUid: IDENTITY.backendUid,
            updatedAt: new Date().toISOString(),
        };
        expect(
            classifyServeRootHolder(
                JSON.stringify({ TCP: { "443": { TCPForward: "127.0.0.1:4321" } } }),
                443,
                MAGIC_DNS,
                record,
                IDENTITY.backendUid,
            ),
        ).toBe("conflict");
        expect(
            classifyServeRootHolder(
                JSON.stringify({ TCP: { "443": { HTTP: true } } }),
                443,
                MAGIC_DNS,
                record,
                IDENTITY.backendUid,
            ),
        ).toBe("conflict");
        expect(
            classifyServeRootHolder(
                JSON.stringify({ TCP: { "443": { TerminateTLS: MAGIC_DNS } } }),
                443,
                MAGIC_DNS,
                record,
                IDENTITY.backendUid,
            ),
        ).toBe("conflict");
        // Real tailscale serve --https=443 sets TCP["443"].HTTPS = true alongside Web
        expect(
            classifyServeRootHolder(
                JSON.stringify({
                    TCP: { "443": { HTTPS: true } },
                    Web: {
                        [`${MAGIC_DNS}:443`]: {
                            Handlers: { "/": { Proxy: "http://127.0.0.1:4321" } },
                        },
                    },
                }),
                443,
                MAGIC_DNS,
                record,
                IDENTITY.backendUid,
            ),
        ).toBe("ours");
    });

    test("disable() while enable() is suspended mid-probe immediately deactivates, aborts promotion, and rolls back", async () => {
        let serveJson = "null";
        const cliCalls: string[][] = [];
        let probeStartedResolve!: () => void;
        const probeStarted = new Promise<void>((r) => {
            probeStartedResolve = r;
        });
        let releaseProbeResolve!: () => void;
        const releaseProbe = new Promise<void>((r) => {
            releaseProbeResolve = r;
        });

        const service = new TailscaleServeService({
            ownershipFile,
            identity: IDENTITY,
            schedule: createFakeScheduler().scheduler,
            runCli: async (args) => {
                cliCalls.push([...args]);
                if (args[0] === "status") {
                    return { ok: true, stdout: runningStatusJson(), stderr: "" };
                }
                if (args[0] === "serve" && args[1] === "status") {
                    return { ok: true, stdout: serveJson, stderr: "" };
                }
                if (args[0] === "serve" && args[1] === "--bg") {
                    serveJson = serveStatusWebJson([
                        { host: MAGIC_DNS, port: 443, proxy: args[3] },
                    ]);
                    return { ok: true, stdout: "", stderr: "" };
                }
                if (args[0] === "serve" && args[3] === "off") {
                    serveJson = "null";
                    return { ok: true, stdout: "", stderr: "" };
                }
                return { ok: true, stdout: "", stderr: "" };
            },
            probeHttp: async () => {
                probeStartedResolve();
                await releaseProbe;
                return { ok: true, status: 200, body: backendBanner(IDENTITY) };
            },
        });

        const enablePromise = service.enable(4321, 443);
        await probeStarted;
        expect(service.getProvisionalProbeAuthority()).not.toBeNull();

        // Call disable() while enable() is awaiting probeHttp -> provisional cleared synchronously!
        const disablePromise = service.disable();
        expect(service.getProvisionalProbeAuthority()).toBeNull();
        expect(service.getActiveAuthority()).toBeNull();

        releaseProbeResolve();
        await Promise.all([enablePromise, disablePromise]);

        expect(service.isActive()).toBe(false);
        expect(service.getStatus().state).toBe("disabled");
        expect(cliCalls).toContainEqual(["serve", "--https=443", "--set-path=/", "off"]);
        expect(existsSync(ownershipFile)).toBe(false);
    });

    test("health check recovers after transient outage, sets provisional probe on MagicDNS rename, and clears active on failed repair", async () => {
        const serviceRef: { current?: TailscaleServeService } = {};
        const { port, auth } = await startRealBackendWithTailscale(serviceRef);

        let dnsName = MAGIC_DNS;
        let tailscaleRunning = true;
        let serveBgShouldFail = false;
        let serveJson = "null";
        const fakeSchedule = createFakeScheduler();

        const service = new TailscaleServeService({
            ownershipFile,
            identity: IDENTITY,
            getLocalPort: () => port,
            schedule: fakeSchedule.scheduler,
            runCli: async (args) => {
                if (args[0] === "status") {
                    return {
                        ok: true,
                        stdout: runningStatusJson({
                            dnsName: `${dnsName}.`,
                            backendState: tailscaleRunning ? "Running" : "Stopped",
                        }),
                        stderr: "",
                    };
                }
                if (args[0] === "serve" && args[1] === "status") {
                    return { ok: true, stdout: serveJson, stderr: "" };
                }
                if (args[0] === "serve" && args[1] === "--bg") {
                    if (serveBgShouldFail) {
                        return {
                            ok: false,
                            kind: "exit",
                            exitCode: 1,
                            stdout: "",
                            stderr: "permission denied",
                        };
                    }
                    serveJson = serveStatusWebJson([{ host: dnsName, port: 443, proxy: args[3] }]);
                    return { ok: true, stdout: "", stderr: "" };
                }
                return { ok: true, stdout: "", stderr: "" };
            },
            probeHttp: async (probeUrl) => {
                const hostHeader = new URL(probeUrl).host;
                const res = await fetch(`http://127.0.0.1:${port}/`, {
                    headers: { Host: hostHeader },
                });
                return { ok: res.ok, status: res.status, body: await res.text() };
            },
        });
        serviceRef.current = service;

        expect((await service.enable(port, 443)).state).toBe("active");
        expect(fakeSchedule.activeIntervalCount()).toBe(1);

        // 1. Transient outage: deactivates authority, keeps repair timer alive, then recovers!
        tailscaleRunning = false;
        fakeSchedule.triggerInterval();
        await service.reconcile({ enabled: true, tailscalePort: 443 });
        expect(service.isActive()).toBe(false);
        expect(service.getStatus().diagnostic).toBe("not-running");
        expect(fakeSchedule.activeIntervalCount()).toBe(1);

        tailscaleRunning = true;
        fakeSchedule.triggerInterval();
        await service.reconcile({ enabled: true, tailscalePort: 443 });
        expect(service.isActive()).toBe(true);
        expect(service.getStatus().state).toBe("active");

        // 2. MagicDNS rename during health check: provisional probe admits GET / on new host!
        dnsName = "renamed-studio.tail1234.ts.net";
        serveJson = "null";
        fakeSchedule.triggerInterval();
        await service.reconcile({ enabled: true, tailscalePort: 443 });
        expect(service.isActive()).toBe(true);
        expect(service.getActiveAuthority()?.magicDnsName).toBe(dnsName);

        // 3. Failed repair clears stale active state and surfaces error
        serveJson = "null";
        serveBgShouldFail = true;
        fakeSchedule.triggerInterval();
        await service.reconcile({ enabled: true, tailscalePort: 443 });
        expect(service.isActive()).toBe(false);
        expect(service.getStatus().state).toBe("error");
        expect(service.getStatus().diagnostic).toBe("permission-denied");
        expect(auth.tailscale?.getActiveAuthority()).toBeNull();
    });

    test("probe-failure rollback retains ownership record if serve off fails so retry can still reclaim own route", async () => {
        let serveJson = "null";
        const service = new TailscaleServeService({
            ownershipFile,
            identity: IDENTITY,
            schedule: createFakeScheduler().scheduler,
            probeAttempts: 1,
            runCli: async (args) => {
                if (args[0] === "status") {
                    return { ok: true, stdout: runningStatusJson(), stderr: "" };
                }
                if (args[0] === "serve" && args[1] === "status") {
                    return { ok: true, stdout: serveJson, stderr: "" };
                }
                if (args[0] === "serve" && args[1] === "--bg") {
                    serveJson = serveStatusWebJson([
                        { host: MAGIC_DNS, port: 443, proxy: args[3] },
                    ]);
                    return { ok: true, stdout: "", stderr: "" };
                }
                if (args[0] === "serve" && args[3] === "off") {
                    return {
                        ok: false,
                        kind: "exit",
                        exitCode: 1,
                        stdout: "",
                        stderr: "transient",
                    };
                }
                return { ok: true, stdout: "", stderr: "" };
            },
            probeHttp: async () => ({ ok: false, status: 502, body: "" }),
        });

        const status = await service.enable(4321, 443);
        expect(status.diagnostic).toBe("probe-failed");
        // Ownership file must remain because `off` failed and our Serve mapping is still live
        expect(existsSync(ownershipFile)).toBe(true);
    });
});
