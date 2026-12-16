import { normalizePairCode, type MobileDeviceSummary } from "@taskflow/shared";
import type { FetchLike } from "./types";

export interface PairExchangeSuccess {
    ok: true;
    token: string;
    device: MobileDeviceSummary;
}

export interface PairExchangeFailure {
    ok: false;
    error: string;
    status: number;
}

export type PairExchangeResult = PairExchangeSuccess | PairExchangeFailure;

export interface AddressOptions {
    /** Dev builds on the simulator may pair with `http://127.0.0.1|localhost[:port]`. */
    allowLoopbackHttp?: boolean;
}

const ADDRESS_PATTERN = /^(?:([a-z][a-z0-9+.-]*):\/\/)?([^/?#]*)(\/?)$/i;
const AUTHORITY_PATTERN = /^([a-z0-9.-]+)(?::(\d{1,5}))?$/;
const MAGIC_DNS_HOST = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+ts\.net$/;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost"]);
const DEFAULT_PORTS: Record<string, string> = { https: "443", http: "80" };

/**
 * The one validator for every way a machine address arrives (link, scan, manual entry).
 * Accepts `host`, `host:port` or `https://host[:port]` with an optional trailing `/`, where the
 * host is a Tailscale MagicDNS name. Returns the canonical origin `https://<host>[:port]`, or
 * null. Parsed by hand: React Native's URL implementation is incomplete.
 */
export function parseMachineAddress(input: string, opts: AddressOptions = {}): string | null {
    const match = ADDRESS_PATTERN.exec(input.trim());
    if (!match) return null;
    const scheme = (match[1] ?? "https").toLowerCase();
    const authority = (match[2] ?? "").toLowerCase();
    const parts = AUTHORITY_PATTERN.exec(authority);
    if (!parts) return null;
    const host = parts[1] ?? "";
    let port: string | undefined;
    if (parts[2] !== undefined) {
        const value = Number(parts[2]);
        if (value < 1 || value > 65_535) return null;
        port = String(value);
    }

    if (scheme === "https") {
        if (!MAGIC_DNS_HOST.test(host)) return null;
    } else if (scheme === "http") {
        if (!opts.allowLoopbackHttp || !LOOPBACK_HOSTS.has(host)) return null;
    } else {
        return null;
    }

    const portSuffix = port !== undefined && port !== DEFAULT_PORTS[scheme] ? `:${port}` : "";
    return `${scheme}://${host}${portSuffix}`;
}

function decodeParam(value: string): string | null {
    try {
        return decodeURIComponent(value.replace(/\+/g, " "));
    } catch {
        return null;
    }
}

/** Reads `taskflow://pair?host=<origin>&code=<code>`; the host goes through `parseMachineAddress`. */
export function parsePairingLink(
    input: string,
    opts: AddressOptions = {},
): { origin: string; code: string } | null {
    const match = /^taskflow:\/\/pair\/?\?(.*)$/i.exec(input.trim());
    if (!match) return null;
    const params = new Map<string, string>();
    for (const pair of (match[1] ?? "").split("&")) {
        const eq = pair.indexOf("=");
        if (eq <= 0) continue;
        const key = decodeParam(pair.slice(0, eq));
        const value = decodeParam(pair.slice(eq + 1));
        if (key === null || value === null || params.has(key)) continue;
        params.set(key, value);
    }
    const host = params.get("host");
    const rawCode = params.get("code");
    if (host === undefined || rawCode === undefined) return null;
    const origin = parseMachineAddress(host, opts);
    const code = normalizePairCode(rawCode);
    if (!origin || !code) return null;
    return { origin, code };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDeviceSummary(value: unknown): value is MobileDeviceSummary {
    return (
        isRecord(value) &&
        typeof value.id === "string" &&
        typeof value.deviceName === "string" &&
        typeof value.createdAt === "string" &&
        typeof value.lastSeenAt === "string" &&
        typeof value.expiresAt === "string" &&
        typeof value.connected === "boolean"
    );
}

/**
 * Trades a one-time pairing code for a token. Redirects are never followed, so the code only
 * ever reaches the machine the user chose.
 */
export async function exchangeMobilePairCode(
    origin: string,
    code: string,
    deviceName: string,
    fetchImpl: FetchLike,
): Promise<PairExchangeResult> {
    try {
        const res = await fetchImpl(`${origin}/api/mobile/pair/exchange`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            cache: "no-store",
            redirect: "manual",
            body: JSON.stringify({
                code: code.trim(),
                ...(deviceName.trim() ? { deviceName: deviceName.trim() } : {}),
            }),
        });
        if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) {
            return {
                ok: false,
                error: "The server redirected the pairing request.",
                status: res.status,
            };
        }
        let data: unknown = null;
        try {
            data = await res.json();
        } catch {
            data = null;
        }
        const record = isRecord(data) ? data : null;
        if (!res.ok) {
            const msg =
                typeof record?.error === "string" && record.error.trim()
                    ? record.error
                    : res.status === 429
                      ? "Too many pairing attempts. Wait a minute and try again."
                      : "Invalid or expired pairing code.";
            return { ok: false, error: msg, status: res.status };
        }
        if (
            record?.ok === true &&
            typeof record.token === "string" &&
            record.token.length > 0 &&
            isDeviceSummary(record.device)
        ) {
            return { ok: true, token: record.token, device: record.device };
        }
        return { ok: false, error: "Unexpected response from server.", status: res.status };
    } catch {
        return { ok: false, error: "Unable to reach Taskflow server.", status: 0 };
    }
}
