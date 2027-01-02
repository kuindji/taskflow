import type { Server, ServerWebSocket } from "bun";
import { randomUUID } from "crypto";
import {
    backendBanner,
    MSG,
    resolveBackendHost,
    WS_CLOSE_SERVICE_RESTART,
    WS_CLOSE_UNAUTHORIZED,
} from "@taskflow/shared";
import type {
    BeaconAnnounce,
    WsRequest,
    WsResponse,
    WsEvent,
    SystemClientsEvent,
} from "@taskflow/shared";
import type { ApiRequestContext, ApiRouter } from "../api/router";
import { Router, type WsPrincipal } from "./router";
import { errorResponse } from "../api/routes/response-helpers";
import {
    checkRequest,
    isUpgradeRequest,
    offersUnansweredToken,
    upgradeHeaders,
    type AuthContext,
} from "./auth";
import type { CdpGateway, CdpSocketData } from "../services/cdp/cdp-gateway";
import type { SimSocketData, SimStreamGateway } from "../services/sim/sim-stream-gateway";

import { createTerminalBroadcaster, type BroadcastOptions } from "./terminal-broadcaster";
import {
    createMobileBroadcastFilter,
    MobileAccessUnavailableError,
    MobileSessionRevokedError,
} from "./mobile-policy";

export interface CreateServerOptions {
    shouldBroadcastToMobile?: (event: WsEvent, client: { clientId: string }) => boolean;
    /** The pairing is still valid (not revoked or expired). */
    isMobileSessionDispatchAllowed?: (mobileSessionId: string) => boolean;
    /** Mobile access is on and reachable right now; when false, pairings stay valid. */
    isMobileAccessAvailable?: () => boolean;
    simStreamGateway?: SimStreamGateway;
}

const SDK_BACKPRESSURE_THRESHOLD = 1_048_576;
/**
 * Bun drops whatever is sent beyond this, and nothing repeats a lost reply or event. So it
 * has room for many full terminal snapshots, and a client that far behind is disconnected:
 * it reconnects and loads everything anew. Streams hold back on their own much earlier.
 */
const MAX_BUFFERED_BYTES = 128 * 1024 * 1024;

export interface SendToClientOptions {
    sdkSessionId?: string;
    /** Override buffered-amount threshold (used by tests to simulate backpressure deterministically). */
    backpressureThreshold?: number;
}

export interface UnicastSocket {
    getBufferedAmount(): number;
    send(data: string, compress?: boolean): number;
}

export function createSdkUnicast<T extends UnicastSocket>(
    lookupClient: (clientId: string) => T | undefined,
    shouldCompress?: (client: T) => boolean,
): {
    sendToClient(clientId: string, event: WsEvent, opts?: SendToClientOptions): boolean;
    drain(client: T): void;
    forget(client: T): void;
    clear(): void;
} {
    const dirtySdkSessions = new Map<T, Set<string>>();

    function recordDirty(client: T, sessionId: string): void {
        let dirty = dirtySdkSessions.get(client);
        if (!dirty) {
            dirty = new Set<string>();
            dirtySdkSessions.set(client, dirty);
        }
        dirty.add(sessionId);
    }

    return {
        sendToClient(clientId, event, opts) {
            const client = lookupClient(clientId);
            if (!client) return false;
            const threshold = opts?.backpressureThreshold ?? SDK_BACKPRESSURE_THRESHOLD;
            if (opts?.sdkSessionId && client.getBufferedAmount() > threshold) {
                recordDirty(client, opts.sdkSessionId);
                return false;
            }
            const sent = client.send(JSON.stringify(event), shouldCompress?.(client));
            if (sent === 0) {
                if (opts?.sdkSessionId) {
                    recordDirty(client, opts.sdkSessionId);
                }
                return false;
            }
            return true;
        },
        drain(client) {
            const dirty = dirtySdkSessions.get(client);
            if (!dirty?.size) return;
            const sent = client.send(
                JSON.stringify({
                    type: MSG.SDK_SESSION_RESYNC,
                    payload: { sessionIds: [...dirty] },
                }),
                shouldCompress?.(client),
            );
            if (sent !== 0) {
                dirtySdkSessions.delete(client);
            }
        },
        forget(client) {
            dirtySdkSessions.delete(client);
        },
        clear() {
            dirtySdkSessions.clear();
        },
    };
}

export function createServer(
    router: Router,
    port: number = 0,
    apiRouter: ApiRouter | undefined,
    cdpGateway: CdpGateway | undefined,
    auth: AuthContext,
    /** Named in the anonymous `GET /` answer, so a client's readiness probe can
     *  tell this backend from another instance on a port it remembered. */
    identity: Pick<BeaconAnnounce, "instanceId" | "backendUid">,
    options?: CreateServerOptions,
): {
    start(): Promise<{ port: number; stop(): void }>;
    broadcast(event: WsEvent, opts?: BroadcastOptions): void;
    sendToClient(clientId: string, event: WsEvent, opts?: SendToClientOptions): boolean;
    onConnect(callback: () => void): void;
    onDisconnect(callback: (clientId: string) => void): void;
    disconnectByMobileSession(mobileSessionId: string): void;
    disconnectAllMobileSessions(reason: "revoked" | "unavailable"): void;
    connectedMobileSessionIds(): Set<string>;
    clientCount(): number;
} {
    type AppSocketData = {
        kind: "app";
        clientId: string;
        principal: WsPrincipal;
        mobileSessionId?: string;
    };
    type SocketData = AppSocketData | CdpSocketData | SimSocketData | { kind: "unauthorized" };
    const simStreamGateway = options?.simStreamGateway;
    let server: Server<SocketData>;
    const clients = new Set<ServerWebSocket<SocketData>>();
    const clientsById = new Map<string, ServerWebSocket<AppSocketData>>();
    const defaultMobileBroadcastFilter = createMobileBroadcastFilter(
        () => false,
        () => false,
    );
    /**
     * Phones are often on a slow network. Everyone else is on this machine or behind an SSH
     * tunnel, where compressing would only cost time.
     */
    const shouldCompress = ({ data }: { data: SocketData }): boolean =>
        data.kind === "app" && data.principal === "mobile";
    const shouldDeliver = (
        client: ServerWebSocket<SocketData>,
        event: WsEvent,
        opts?: BroadcastOptions,
    ): boolean => {
        if (client.data.kind !== "app") return false;
        if (opts?.audience && opts.audience !== client.data.principal) return false;
        if (client.data.principal === "mobile") {
            const mobileId = client.data.mobileSessionId;
            if (
                !mobileId ||
                (options?.isMobileSessionDispatchAllowed &&
                    !options.isMobileSessionDispatchAllowed(mobileId)) ||
                (options?.isMobileAccessAvailable && !options.isMobileAccessAvailable())
            ) {
                return false;
            }
            return options?.shouldBroadcastToMobile
                ? options.shouldBroadcastToMobile(event, client.data)
                : defaultMobileBroadcastFilter(event, client.data);
        }
        return true;
    };
    const broadcaster = createTerminalBroadcaster(clients, shouldDeliver, shouldCompress);
    const sdkUnicast = createSdkUnicast<ServerWebSocket<AppSocketData>>(
        (clientId) => clientsById.get(clientId),
        shouldCompress,
    );
    let connectCallback: (() => void) | null = null;
    const disconnectCallbacks = new Set<(clientId: string) => void>();

    function onConnect(callback: () => void): void {
        connectCallback = callback;
    }

    /** Fired when a connection closes, so per-client resources can be released. */
    function onDisconnect(callback: (clientId: string) => void): void {
        disconnectCallbacks.add(callback);
    }

    function notifyDisconnect(clientId: string): void {
        for (const callback of disconnectCallbacks) {
            callback(clientId);
        }
    }

    const sendToClient = sdkUnicast.sendToClient;

    function disconnectByMobileSession(mobileSessionId: string): void {
        for (const ws of clientsById.values()) {
            if (ws.data.principal === "mobile" && ws.data.mobileSessionId === mobileSessionId) {
                ws.close(WS_CLOSE_UNAUTHORIZED, "revoked");
            }
        }
    }

    /**
     * `revoked` ends every pairing (clients must pair again); `unavailable` (Tailscale off,
     * shutdown) keeps pairings valid so clients reconnect once access returns.
     */
    function disconnectAllMobileSessions(reason: "revoked" | "unavailable"): void {
        const code = reason === "revoked" ? WS_CLOSE_UNAUTHORIZED : WS_CLOSE_SERVICE_RESTART;
        for (const ws of clientsById.values()) {
            if (ws.data.principal === "mobile") {
                ws.close(code, reason);
            }
        }
    }

    function connectedMobileSessionIds(): Set<string> {
        const ids = new Set<string>();
        for (const ws of clientsById.values()) {
            if (ws.data.principal === "mobile" && ws.data.mobileSessionId) {
                ids.add(ws.data.mobileSessionId);
            }
        }
        return ids;
    }

    const broadcast = broadcaster.broadcast;

    /**
     * How many clients are attached right now. The count is otherwise only
     * broadcast, and a client that has just opened its socket cannot hear the
     * broadcast announcing its own arrival — the frame is on the wire before
     * anything downstream of `connect()` has subscribed — so it has to be able
     * to ask for the current value once and follow the broadcasts from there.
     */
    function clientCount(): number {
        return clients.size;
    }

    function broadcastClientCount(): void {
        const payload: SystemClientsEvent = { count: clients.size };
        broadcast({ type: MSG.SYSTEM_CLIENTS, payload });
    }

    const banner = backendBanner(identity);

    async function start() {
        server = Bun.serve({
            port,
            hostname: resolveBackendHost(),
            async fetch(req, server) {
                const url = new URL(req.url);
                const verdict = checkRequest(req, url, auth);
                let unauthorized = false;
                if (!verdict.ok) {
                    if (verdict.reason !== "credential") return errorResponse("Forbidden", 403);
                    else if (!isUpgradeRequest(req)) return errorResponse("Unauthorized", 401);
                    else unauthorized = true;
                }
                if (verdict.ok && verdict.kind === "identity-probe")
                    return new Response(banner, { status: 200 });
                if (verdict.ok && verdict.kind === "mobile-public") {
                    if (
                        req.method === "POST" &&
                        url.pathname === "/api/mobile/pair/exchange" &&
                        apiRouter
                    ) {
                        const response = await apiRouter.handle(req, {
                            principal: "mobile-public",
                        });
                        if (response) return response;
                    }
                    return errorResponse("Forbidden", 403);
                }
                if (verdict.ok && verdict.kind === "media") {
                    const response = await apiRouter?.handle(req, { principal: "media-token" });
                    return response ?? new Response("Not Found", { status: 404 });
                }
                if (isUpgradeRequest(req) && offersUnansweredToken(req))
                    return errorResponse("Unauthorized", 401);
                if (unauthorized) {
                    if (
                        server.upgrade(req, {
                            data: { kind: "unauthorized" },
                            headers: upgradeHeaders(req),
                        })
                    )
                        return;
                    return errorResponse("Unauthorized", 401);
                }
                const authHeader = req.headers.get("authorization");
                const rawBearer =
                    authHeader && authHeader.toLowerCase().startsWith("bearer ")
                        ? authHeader.slice(7).trim()
                        : undefined;
                const authCtx: ApiRequestContext =
                    verdict.ok && verdict.kind === "authenticated"
                        ? verdict.principal === "sdk-agent"
                            ? {
                                  principal: "sdk-agent",
                                  sessionId: verdict.sessionId,
                                  owner: verdict.owner,
                                  revalidateOwner:
                                      rawBearer && auth.verifyAgentToken
                                          ? () => auth.verifyAgentToken?.(rawBearer)?.owner ?? null
                                          : undefined,
                              }
                            : verdict.principal === "mobile"
                              ? {
                                    principal: "mobile",
                                    mobileSessionId: verdict.mobileSessionId,
                                }
                              : { principal: "local" }
                        : { principal: "local" };
                const path = url.pathname;
                if (path.startsWith("/cdp/")) {
                    if (authCtx.principal !== "local") return errorResponse("Forbidden", 403);
                    const match = /^\/cdp\/([^/]+)\/[^/]+\/devtools\/browser$/.exec(path);
                    if (
                        match &&
                        cdpGateway &&
                        server.upgrade(req, {
                            data: { kind: "cdp", tabId: match[1], connId: randomUUID() },
                            headers: upgradeHeaders(req),
                        })
                    )
                        return;
                    if (req.headers.get("upgrade"))
                        return new Response("Not found", { status: 404 });
                    if (
                        /^\/cdp\/[^/]+\/[^/]+\/json(?:\/version\/?|\/list)?$/.test(path) &&
                        apiRouter
                    ) {
                        const response = await apiRouter.handle(req, authCtx);
                        if (response) return response;
                    }
                    return new Response("Not found", { status: 404 });
                }
                if (path.startsWith("/sim/")) {
                    if (authCtx.principal !== "local") return errorResponse("Forbidden", 403);
                    const match = /^\/sim\/([^/]+)\/stream$/.exec(path);
                    if (
                        match &&
                        simStreamGateway &&
                        server.upgrade(req, {
                            data: { kind: "sim", tabId: match[1], connId: randomUUID() },
                            headers: upgradeHeaders(req),
                        })
                    )
                        return;
                    return new Response("Not found", { status: 404 });
                }
                if (isUpgradeRequest(req)) {
                    if (authCtx.principal === "sdk-agent") return errorResponse("Forbidden", 403);
                    const wsData: AppSocketData =
                        authCtx.principal === "mobile"
                            ? {
                                  kind: "app",
                                  clientId: randomUUID(),
                                  principal: "mobile",
                                  mobileSessionId: authCtx.mobileSessionId,
                              }
                            : {
                                  kind: "app",
                                  clientId: randomUUID(),
                                  principal: "local",
                              };
                    if (
                        server.upgrade(req, {
                            data: wsData,
                            headers: upgradeHeaders(req),
                        })
                    )
                        return;
                }
                if (apiRouter) {
                    // Bun drops a request that is quiet for 10 s, and its caller takes the work
                    // for failed. Changes can wait much longer for an init command, an agent's
                    // start or a cleanup; each of those has its own limit.
                    if (req.method !== "GET") server.timeout(req, 0);
                    // A usage reader can take 25 s, plus account folder lookups.
                    else if (path === "/api/usage-limits") server.timeout(req, 35);
                    const response = await apiRouter.handle(req, authCtx);
                    if (response) return response;
                }
                return new Response(banner, { status: 200 });
            },
            websocket: {
                backpressureLimit: MAX_BUFFERED_BYTES,
                closeOnBackpressureLimit: true,
                // Only what is sent with the compress flag is compressed. A compressor of its own
                // lets a connection reuse what it sent before; without that, the small frames of
                // a streamed reply hardly shrink.
                perMessageDeflate: { compress: "dedicated", decompress: "shared" },
                open(ws) {
                    if (ws.data.kind === "unauthorized") {
                        ws.close(WS_CLOSE_UNAUTHORIZED, "unauthorized");
                        return;
                    }
                    if (ws.data.kind === "cdp") {
                        cdpGateway?.open(ws as ServerWebSocket<CdpSocketData>);
                        return;
                    }
                    if (ws.data.kind === "sim") {
                        simStreamGateway?.open(ws as ServerWebSocket<SimSocketData>);
                        return;
                    }
                    clients.add(ws);
                    const appWs = ws as ServerWebSocket<AppSocketData>;
                    clientsById.set(appWs.data.clientId, appWs);
                    if (connectCallback) connectCallback();
                    broadcastClientCount();
                },
                close(ws) {
                    if (ws.data.kind === "unauthorized") return;
                    if (ws.data.kind === "cdp") {
                        cdpGateway?.close(ws as ServerWebSocket<CdpSocketData>);
                        return;
                    }
                    if (ws.data.kind === "sim") {
                        simStreamGateway?.close(ws as ServerWebSocket<SimSocketData>);
                        return;
                    }
                    const appWs = ws as ServerWebSocket<AppSocketData>;
                    broadcaster.forget(ws);
                    sdkUnicast.forget(appWs);
                    clientsById.delete(appWs.data.clientId);
                    clients.delete(ws);
                    notifyDisconnect(appWs.data.clientId);
                    broadcastClientCount();
                },
                drain(ws) {
                    if (ws.data.kind === "app") {
                        broadcaster.drain(ws);
                        sdkUnicast.drain(ws as ServerWebSocket<AppSocketData>);
                    } else if (ws.data.kind === "sim") {
                        simStreamGateway?.drain(ws as ServerWebSocket<SimSocketData>);
                    }
                },
                async message(ws, message) {
                    if (ws.data.kind === "unauthorized") return;
                    if (ws.data.kind === "sim") {
                        simStreamGateway?.message(ws as ServerWebSocket<SimSocketData>, message);
                        return;
                    }
                    const raw =
                        typeof message === "string" ? message : new TextDecoder().decode(message);
                    if (ws.data.kind === "cdp") {
                        cdpGateway?.message(ws as ServerWebSocket<CdpSocketData>, raw);
                        return;
                    }
                    if (ws.data.principal === "mobile") {
                        const mobileId = ws.data.mobileSessionId;
                        if (
                            !mobileId ||
                            (options?.isMobileSessionDispatchAllowed &&
                                !options.isMobileSessionDispatchAllowed(mobileId))
                        ) {
                            ws.close(WS_CLOSE_UNAUTHORIZED, "revoked");
                            return;
                        }
                        if (
                            options?.isMobileAccessAvailable &&
                            !options.isMobileAccessAvailable()
                        ) {
                            ws.close(WS_CLOSE_SERVICE_RESTART, "unavailable");
                            return;
                        }
                    }
                    let request: WsRequest;
                    try {
                        const parsed: unknown = JSON.parse(raw);
                        if (
                            typeof parsed !== "object" ||
                            parsed === null ||
                            Array.isArray(parsed)
                        ) {
                            ws.send(JSON.stringify({ error: "Invalid request frame" }));
                            return;
                        }
                        request = parsed as WsRequest;
                    } catch {
                        ws.send(JSON.stringify({ error: "Invalid JSON" }));
                        return;
                    }

                    try {
                        const result = await router.handle(request.type, request.payload, {
                            clientId: ws.data.clientId,
                            principal: ws.data.principal,
                            mobileSessionId: ws.data.mobileSessionId,
                        });
                        if (!request.correlationId) return;
                        const response: WsResponse = {
                            correlationId: request.correlationId,
                            type: request.type,
                            payload: result,
                        };
                        ws.send(JSON.stringify(response), shouldCompress(ws));
                    } catch (err) {
                        if (ws.data.principal === "mobile") {
                            if (err instanceof MobileSessionRevokedError) {
                                ws.close(WS_CLOSE_UNAUTHORIZED, "revoked");
                                return;
                            }
                            if (err instanceof MobileAccessUnavailableError) {
                                ws.close(WS_CLOSE_SERVICE_RESTART, "unavailable");
                                return;
                            }
                        }
                        if (!request?.correlationId) return;
                        const response: WsResponse = {
                            correlationId: request.correlationId,
                            type: request.type,
                            payload: null,
                            error: err instanceof Error ? err.message : "Unknown error",
                        };
                        ws.send(JSON.stringify(response), shouldCompress(ws));
                    } finally {
                        // The socket can close while a request is still running. What that
                        // request acquired for the client came after `close` fired and would
                        // never be released, so report the disconnect again now it has settled.
                        if (!clients.has(ws)) notifyDisconnect(ws.data.clientId);
                    }
                },
            },
        });

        return {
            port: server.port ?? 0,
            stop() {
                broadcaster.clear();
                sdkUnicast.clear();
                clientsById.clear();
                void server.stop();
            },
        };
    }

    return {
        start,
        broadcast,
        sendToClient,
        onConnect,
        onDisconnect,
        disconnectByMobileSession,
        disconnectAllMobileSessions,
        connectedMobileSessionIds,
        clientCount,
    };
}
