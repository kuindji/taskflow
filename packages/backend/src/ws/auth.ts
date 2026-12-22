import { createHmac, timingSafeEqual } from "crypto";
import {
    DEFAULT_TAILSCALE_SERVE_PORT,
    isLoopback,
    matchMediaRoute,
    type SessionOwnerRef,
} from "@taskflow/shared";

export interface VerifiedAgentToken {
    sessionId: string;
    owner: SessionOwnerRef;
}

export interface VerifiedMobileToken {
    mobileSessionId: string;
}

export interface TailscaleAuthAccess {
    getActiveAuthority(): {
        authority: string;
        origin: string;
        magicDnsName: string;
        servePort: number;
    } | null;
    getProvisionalProbeAuthority(): {
        authority: string;
        magicDnsName: string;
        servePort: number;
    } | null;
}

export interface AuthContext {
    token: string;
    allowedOrigins: ReadonlySet<string>;
    verifyAgentToken?: (token: string) => VerifiedAgentToken | null;
    tailscale?: TailscaleAuthAccess;
    verifyMobileToken?: (token: string) => VerifiedMobileToken | null;
    devMobileLoopbackEnabled?: boolean;
    devMobileOrigins?: ReadonlySet<string>;
}

export type AuthReason = "host" | "origin" | "credential" | "forbidden";

export type AuthVerdict =
    | { ok: true; kind: "identity-probe" }
    | { ok: true; kind: "mobile-public" }
    | { ok: true; kind: "media" }
    | { ok: true; kind: "authenticated"; principal: "local" }
    | { ok: true; kind: "authenticated"; principal: "mobile"; mobileSessionId: string }
    | {
          ok: true;
          kind: "authenticated";
          principal: "sdk-agent";
          sessionId: string;
          owner: SessionOwnerRef;
      }
    | { ok: false; reason: AuthReason };

const DEFAULT_DEV_MOBILE_ORIGINS = new Set(["http://localhost:5174", "http://127.0.0.1:5174"]);

export function parseUiOrigins(raw: string | undefined): Set<string> {
    const origins = new Set(["file://", "null"]);
    for (const entry of raw?.split(",") ?? []) {
        try {
            const origin = new URL(entry.trim()).origin;
            if (origin !== "null") origins.add(origin);
        } catch {
            // Invalid entries do not add an origin.
        }
    }
    return origins;
}

function tokensEqual(candidate: string, token: string): boolean {
    const a = Buffer.from(candidate, "utf-8");
    const b = Buffer.from(token, "utf-8");
    return a.length === b.length && timingSafeEqual(a, b);
}

export function cdpKey(token: string, tabId: string): string {
    return createHmac("sha256", token).update(`cdp:${tabId}`).digest("base64url");
}

// Bun upgrades when any comma-separated Upgrade token is websocket.
export function isUpgradeRequest(req: Request): boolean {
    return (
        req.headers
            .get("upgrade")
            ?.split(",")
            .some((part) => part.trim().toLowerCase() === "websocket") ?? false
    );
}

function offeredProtocols(req: Request): string[] {
    return (
        req.headers
            .get("sec-websocket-protocol")
            ?.split(",")
            .map((part) => part.trim()) ?? []
    );
}

// Bun echoes the first offered protocol when the upgrade sets none, so an
// auth entry offered without `taskflow` would come back in the response.
export function offersUnansweredToken(req: Request): boolean {
    const protocols = offeredProtocols(req);
    return (
        !protocols.includes("taskflow") &&
        protocols.some(
            (protocol) =>
                protocol.startsWith("taskflow.auth.") || protocol.startsWith("taskflow.mobile."),
        )
    );
}

export function upgradeHeaders(req: Request): Record<string, string> | undefined {
    return offeredProtocols(req).includes("taskflow")
        ? { "Sec-WebSocket-Protocol": "taskflow" }
        : undefined;
}

function parseStrictHost(
    hostHeader: string,
    defaultPort: number,
): { hostname: string; port: number } | null {
    const trimmed = hostHeader.trim();
    if (!trimmed || /[\s/@?#]/.test(trimmed)) return null;
    try {
        const scheme = defaultPort === 443 ? "https" : "http";
        const parsed = new URL(`${scheme}://${trimmed}`);
        if (
            parsed.username !== "" ||
            parsed.password !== "" ||
            parsed.pathname !== "/" ||
            parsed.search !== "" ||
            parsed.hash !== ""
        ) {
            return null;
        }
        const hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
        const port = parsed.port === "" ? defaultPort : Number(parsed.port);
        if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
        return { hostname, port };
    } catch {
        return null;
    }
}

function matchesTailscaleAuthority(
    hostHeader: string,
    target: { magicDnsName: string; servePort: number },
): boolean {
    const parsed = parseStrictHost(hostHeader, DEFAULT_TAILSCALE_SERVE_PORT);
    if (!parsed) return false;
    const expectedHost = target.magicDnsName.trim().replace(/\.$/u, "").toLowerCase();
    return parsed.hostname === expectedHost && parsed.port === target.servePort;
}

function isAllowedMobileOrigin(
    origin: string | null,
    hostHeader: string,
    activeTailnet: { origin: string } | null,
    ctx: AuthContext,
): boolean {
    if (origin === null) return true;
    if (origin === "file://" || origin === "null") return false;
    if (activeTailnet && origin.toLowerCase() === activeTailnet.origin.toLowerCase()) {
        return true;
    }
    if (ctx.devMobileLoopbackEnabled) {
        const devOrigins = ctx.devMobileOrigins ?? DEFAULT_DEV_MOBILE_ORIGINS;
        if (devOrigins.has(origin)) return true;
        try {
            const originUrl = new URL(origin);
            const hostUrl = new URL(`http://${hostHeader.trim()}`);
            if (originUrl.protocol === "http:" && origin === hostUrl.origin) {
                return true;
            }
        } catch {
            return false;
        }
    }
    return false;
}

/** The only unauthenticated mobile route: trading a pairing code for a token. */
function isMobilePublicRequest(req: Request, url: URL): boolean {
    if (req.headers.has("upgrade")) return false;
    return req.method === "POST" && url.pathname === "/api/mobile/pair/exchange";
}

function extractMobileTokenCandidates(req: Request): string[] {
    const candidates: string[] = [];
    const bearer = /^Bearer (.+)$/i.exec(req.headers.get("authorization") ?? "");
    if (bearer) candidates.push(bearer[1].trim());
    if (isUpgradeRequest(req)) {
        const protocols = offeredProtocols(req);
        if (protocols.includes("taskflow")) {
            for (const protocol of protocols) {
                if (protocol.startsWith("taskflow.mobile.")) {
                    candidates.push(protocol.slice("taskflow.mobile.".length));
                }
            }
        }
    }
    return candidates;
}

export function checkRequest(req: Request, url: URL, ctx: AuthContext): AuthVerdict {
    const host = req.headers.get("host");
    if (!host) return { ok: false, reason: "host" };

    const parsedLoopback = parseStrictHost(host, 80);
    const isLoopbackHost = parsedLoopback !== null && isLoopback(parsedLoopback.hostname);

    const activeTailnet = ctx.tailscale?.getActiveAuthority() ?? null;
    const isActiveTailnetHost =
        activeTailnet !== null && matchesTailscaleAuthority(host, activeTailnet);

    const provisionalProbe = ctx.tailscale?.getProvisionalProbeAuthority() ?? null;
    const isProvisionalProbeHost =
        !isActiveTailnetHost &&
        provisionalProbe !== null &&
        matchesTailscaleAuthority(host, provisionalProbe);

    if (!isLoopbackHost && !isActiveTailnetHost && !isProvisionalProbeHost) {
        return { ok: false, reason: "host" };
    }

    // Exact media routes on loopback or the active Tailnet host: the signed token in the path
    // is the credential and the response is non-credentialed, so any Origin (including `null`
    // from the packaged renderer) is accepted. Never an upgrade, never the provisional host.
    if (
        (isLoopbackHost || isActiveTailnetHost) &&
        !req.headers.has("upgrade") &&
        matchMediaRoute(req.method, url.pathname) !== null
    ) {
        return { ok: true, kind: "media" };
    }

    const origin = req.headers.get("origin");

    // Provisional probe host admits ONLY non-upgrade GET / on that exact host:port.
    if (isProvisionalProbeHost && !isLoopbackHost) {
        if (origin !== null) return { ok: false, reason: "origin" };
        if (req.method === "GET" && url.pathname === "/" && !req.headers.has("upgrade")) {
            return { ok: true, kind: "identity-probe" };
        }
        return { ok: false, reason: "host" };
    }

    // Active Tailscale host accepts ONLY exact tailnet origin, identity-probe, the public mobile
    // pair exchange, and mobile bearer/subprotocol credentials (never desktop/agent tokens).
    if (isActiveTailnetHost && !isLoopbackHost) {
        if (origin !== null && origin.toLowerCase() !== activeTailnet.origin.toLowerCase()) {
            return { ok: false, reason: "origin" };
        }
        if (req.method === "GET" && url.pathname === "/" && !req.headers.has("upgrade")) {
            return { ok: true, kind: "identity-probe" };
        }
        if (url.pathname.startsWith("/cdp/")) {
            return { ok: false, reason: "forbidden" };
        }
        if (isMobilePublicRequest(req, url)) {
            return { ok: true, kind: "mobile-public" };
        }
        if (ctx.verifyMobileToken) {
            for (const candidate of extractMobileTokenCandidates(req)) {
                const verified = ctx.verifyMobileToken(candidate);
                if (verified) {
                    return {
                        ok: true,
                        kind: "authenticated",
                        principal: "mobile",
                        mobileSessionId: verified.mobileSessionId,
                    };
                }
            }
        }
        // Reject local desktop / sdk-agent credentials on active Tailscale host with credential failure.
        return { ok: false, reason: "credential" };
    }

    // Loopback host: supports local desktop/CLI/TUI/CDP, sdk-agent, and (when enabled) mobile dev/testing.
    const mobileEnabled = activeTailnet !== null || ctx.devMobileLoopbackEnabled === true;
    const localOriginOk = origin === null || ctx.allowedOrigins.has(origin);
    const mobileOriginOk = isAllowedMobileOrigin(origin, host, activeTailnet, ctx);

    if (!localOriginOk && !(mobileEnabled && mobileOriginOk)) {
        return { ok: false, reason: "origin" };
    }

    if (req.method === "GET" && url.pathname === "/" && !req.headers.has("upgrade")) {
        return { ok: true, kind: "identity-probe" };
    }

    // Local master credentials & sdk-agent tokens require a local-allowed origin.
    const bearer = /^Bearer (.+)$/i.exec(req.headers.get("authorization") ?? "");
    if (localOriginOk) {
        const localCandidates: string[] = [];
        const agentCandidates: string[] = [];
        if (bearer) {
            localCandidates.push(bearer[1]);
            agentCandidates.push(bearer[1]);
        }
        if (isUpgradeRequest(req)) {
            const protocols = offeredProtocols(req);
            if (protocols.includes("taskflow")) {
                for (const protocol of protocols) {
                    if (protocol.startsWith("taskflow.auth.")) {
                        localCandidates.push(protocol.slice("taskflow.auth.".length));
                    }
                }
            }
        }
        if (
            req.method === "GET" &&
            (url.pathname === "/api/file/raw" ||
                /^\/api\/flow\/artifact\/[^/]+\/[^/]+\/[^/]+\/raw$/.test(url.pathname))
        ) {
            const token = url.searchParams.get("token");
            if (token !== null) {
                localCandidates.push(token);
                agentCandidates.push(token);
            }
        }
        const cdpPath = /^\/cdp\/([^/]+)\/([^/]+)(?:\/|$)/.exec(url.pathname);
        if (
            localCandidates.some((candidate) => tokensEqual(candidate, ctx.token)) ||
            (cdpPath !== null && tokensEqual(cdpPath[2], cdpKey(ctx.token, cdpPath[1])))
        ) {
            return { ok: true, kind: "authenticated", principal: "local" };
        }

        for (const candidate of agentCandidates) {
            const verified = ctx.verifyAgentToken?.(candidate);
            if (verified) {
                // sdk-agent tokens may never upgrade to WebSocket. Tabs carry their own key for /cdp/*.
                if (isUpgradeRequest(req) || url.pathname.startsWith("/cdp/")) {
                    return { ok: false, reason: "forbidden" };
                }
                return {
                    ok: true,
                    kind: "authenticated",
                    principal: "sdk-agent",
                    sessionId: verified.sessionId,
                    owner: verified.owner,
                };
            }
        }
    }

    // Public mobile routes on loopback (only when mobile access or dev mobile loopback is enabled).
    if (mobileEnabled && isMobilePublicRequest(req, url)) {
        if (!mobileOriginOk) return { ok: false, reason: "origin" };
        return { ok: true, kind: "mobile-public" };
    }

    // Mobile credentials on loopback (strictly checked against mobile origins & never allowed on /cdp/*).
    if (ctx.verifyMobileToken) {
        const mobileCandidates = extractMobileTokenCandidates(req);
        for (const candidate of mobileCandidates) {
            const verified = ctx.verifyMobileToken(candidate);
            if (verified) {
                if (url.pathname.startsWith("/cdp/")) {
                    return { ok: false, reason: "forbidden" };
                }
                if (!mobileOriginOk) {
                    return { ok: false, reason: "origin" };
                }
                if (!mobileEnabled) {
                    return { ok: false, reason: "forbidden" };
                }
                return {
                    ok: true,
                    kind: "authenticated",
                    principal: "mobile",
                    mobileSessionId: verified.mobileSessionId,
                };
            }
        }
    }

    // Reject local desktop / sdk-agent credentials presented from mobile-only dev origins with 403.
    if (!localOriginOk && bearer) {
        if (tokensEqual(bearer[1], ctx.token) || ctx.verifyAgentToken?.(bearer[1])) {
            return { ok: false, reason: "origin" };
        }
    }

    return { ok: false, reason: "credential" };
}
