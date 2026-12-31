import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "crypto";
import { readFile } from "fs/promises";
import { isDeepStrictEqual } from "util";
import {
    formatPairingLink,
    normalizePairCode,
    PAIR_CODE_ALPHABET,
    type MobileDeviceSummary,
    type MobilePairCreateResponse,
    type MobilePushRegisterPayload,
    type PhoneAlertSettings,
    type PushRegistration,
    type PushRelayAccess,
} from "@taskflow/shared";
import { parsePushAddress, type RelaySendResponse } from "@taskflow/shared/push-relay";
import { isRecord } from "./cli-probe";
import { writePrivateJsonAtomic } from "./write-file-atomic";

const PAIRING_CODE_TTL_MS = 5 * 60 * 1000;
const MAX_ACTIVE_PAIRING_CODES = 5;
const EXCHANGE_RATE_LIMIT_WINDOW_MS = 60 * 1000;
const EXCHANGE_RATE_LIMIT_MAX_ATTEMPTS = 10;
const MOBILE_SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const LAST_SEEN_PERSIST_INTERVAL_MS = 60 * 1000;
const MAX_DEVICE_NAME_LENGTH = 64;
const PAIRING_CODE_LENGTH = 8;
const MAX_RELAY_URL_LENGTH = 200;

interface StoredMobileSession {
    id: string;
    deviceName: string;
    tokenHash: string;
    createdAt: string;
    lastSeenAt: string;
    expiresAt: string;
    push?: MobilePushRegisterPayload;
    /** Kept beside `push`, so it outlives a registration Apple refused. */
    lastPushError?: string;
    /** SHA-256 of the last ticket the relay refused, so the phone can't bring it back. */
    refusedTicket?: string;
}

interface StoredMobileSessionsFile {
    version: 1;
    sessions: StoredMobileSession[];
}

interface PendingPairingCode {
    hashHex: string;
    hashBuf: Buffer;
    createdAtMs: number;
    expiresAtMs: number;
    expiresAt: string;
}

export interface VerifiedMobileSession {
    mobileSessionId: string;
    deviceName: string;
    expiresAt: string;
}

/** A phone that can be sent notifications. */
export interface PushTarget {
    mobileSessionId: string;
    deviceName: string;
    registration: PushRegistration;
    alerts: PhoneAlertSettings;
    /** Hides chat IDs from the relay. It stays the same for as long as the pairing. */
    groupKey: string;
}

/** What became of a notification that was sent, by either route. */
export type PushSendResult = RelaySendResponse;

export type MobilePairExchangeResult =
    | { ok: true; token: string; device: MobileDeviceSummary }
    | { ok: false; reason: "rate-limited" | "invalid-code" };

export interface MobileAuthServiceDeps {
    sessionsFile: string;
    now?: () => number;
    onRevokeDevice?: (mobileSessionId: string) => void;
    onRevokeAll?: () => void;
}

function sha256Buffer(value: string): Buffer {
    return createHash("sha256").update(value, "utf-8").digest();
}

function generatePairingCode(): string {
    let code = "";
    for (let i = 0; i < PAIRING_CODE_LENGTH; i += 1) {
        code += PAIR_CODE_ALPHABET[randomInt(PAIR_CODE_ALPHABET.length)];
    }
    return code;
}

function sanitizeDeviceName(raw: unknown): string {
    if (typeof raw !== "string") return "Mobile Device";
    const trimmed = raw.trim().replace(/\s+/g, " ");
    if (!trimmed) return "Mobile Device";
    return trimmed.slice(0, MAX_DEVICE_NAME_LENGTH);
}

function parseToken(rawToken: string): { id: string; secret: string } | null {
    const dot = rawToken.indexOf(".");
    if (dot <= 0 || dot === rawToken.length - 1) return null;
    if (rawToken.indexOf(".", dot + 1) !== -1) return null;
    const id = rawToken.slice(0, dot);
    const secret = rawToken.slice(dot + 1);
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) return null;
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(secret)) return null;
    return { id, secret };
}

function isStoredSession(value: unknown): value is StoredMobileSession {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
    const rec = value as Record<string, unknown>;
    return (
        typeof rec.id === "string" &&
        rec.id.length > 0 &&
        typeof rec.deviceName === "string" &&
        typeof rec.tokenHash === "string" &&
        /^[0-9a-f]{64}$/i.test(rec.tokenHash) &&
        typeof rec.createdAt === "string" &&
        typeof rec.lastSeenAt === "string" &&
        typeof rec.expiresAt === "string"
    );
}

function isBase64Url(value: unknown, bytes: number): value is string {
    if (typeof value !== "string") return false;
    const decoded = Buffer.from(value, "base64url");
    return decoded.length === bytes && decoded.toString("base64url") === value;
}

function isHttpsOrigin(value: unknown): value is string {
    return (
        typeof value === "string" &&
        value.length <= MAX_RELAY_URL_LENGTH &&
        value.startsWith("https://") &&
        URL.canParse(value) &&
        new URL(value).origin === value
    );
}

/** Null when anything in it is malformed. */
function parseRelayAccess(value: unknown): PushRelayAccess | null {
    if (!isRecord(value) || !isRecord(value.key)) return null;
    const {
        url,
        ticket,
        key: { id, secret },
    } = value;
    if (!isHttpsOrigin(url)) return null;
    if (typeof ticket !== "string" || !/^[\w.-]{1,1024}$/.test(ticket)) return null;
    if (!isBase64Url(id, 8) || !isBase64Url(secret, 32)) return null;
    return { url, ticket, key: { id, secret } };
}

/** Null when anything in it is malformed. */
function parseRegistration(value: unknown): PushRegistration | null {
    const address = parsePushAddress(value);
    if (!address || !isRecord(value) || value.relay === undefined) return address;
    const relay = parseRelayAccess(value.relay);
    return relay && { ...address, relay };
}

function withoutRelay({ token, bundleId, environment }: PushRegistration): PushRegistration {
    return { token, bundleId, environment };
}

/** Null when anything in it is malformed. */
export function parsePushRegister(value: unknown): MobilePushRegisterPayload | null {
    if (!isRecord(value) || !isRecord(value.alerts)) return null;
    const { enabled, requests, finished } = value.alerts;
    if (
        typeof enabled !== "boolean" ||
        typeof requests !== "boolean" ||
        typeof finished !== "boolean"
    ) {
        return null;
    }
    const alerts = { enabled, requests, finished };
    if (value.registration === null) return { registration: null, alerts };
    const registration = parseRegistration(value.registration);
    return registration && { registration, alerts };
}

export class MobileAuthService {
    private readonly sessionsFile: string;
    private readonly now: () => number;
    private readonly onRevokeDevice?: (mobileSessionId: string) => void;
    private readonly onRevokeAll?: () => void;

    private readonly sessions = new Map<string, StoredMobileSession>();
    private readonly pairingCodes = new Map<string, PendingPairingCode>();
    private exchangeAttempts: number[] = [];
    private persistQueue: Promise<void> = Promise.resolve();
    /** Counts the saves asked for, and which of them is on disk. */
    private wantedSave = 0;
    private finishedSave = 0;
    private lastSeenPersistedAt = new Map<string, number>();

    constructor(deps: MobileAuthServiceDeps) {
        this.sessionsFile = deps.sessionsFile;
        this.now = deps.now ?? (() => Date.now());
        this.onRevokeDevice = deps.onRevokeDevice;
        this.onRevokeAll = deps.onRevokeAll;
    }

    async init(): Promise<void> {
        let parsed: unknown;
        try {
            const raw = await readFile(this.sessionsFile, "utf-8");
            parsed = JSON.parse(raw);
        } catch {
            return;
        }
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return;
        const file = parsed as Partial<StoredMobileSessionsFile>;
        if (!Array.isArray(file.sessions)) return;

        const nowMs = this.now();
        let droppedExpired = false;
        this.sessions.clear();
        for (const entry of file.sessions) {
            if (!isStoredSession(entry)) {
                droppedExpired = true;
                continue;
            }
            const expiresMs = Date.parse(entry.expiresAt);
            if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) {
                droppedExpired = true;
                continue;
            }
            this.sessions.set(entry.id, {
                ...entry,
                push: parsePushRegister(entry.push) ?? undefined,
                lastPushError:
                    typeof entry.lastPushError === "string" ? entry.lastPushError : undefined,
                refusedTicket:
                    typeof entry.refusedTicket === "string" ? entry.refusedTicket : undefined,
            });
        }
        if (droppedExpired) {
            await this.persistNow();
        }
    }

    private pruneExpiredCodes(nowMs: number): void {
        for (const [key, entry] of this.pairingCodes) {
            if (entry.expiresAtMs <= nowMs) {
                this.pairingCodes.delete(key);
            }
        }
    }

    /** Slides the 90-day window forward from `nowMs` and persists on the last-seen throttle. */
    private touch(record: StoredMobileSession, nowMs: number): void {
        record.lastSeenAt = new Date(nowMs).toISOString();
        record.expiresAt = new Date(nowMs + MOBILE_SESSION_TTL_MS).toISOString();
        const lastPersisted = this.lastSeenPersistedAt.get(record.id) ?? 0;
        if (nowMs - lastPersisted >= LAST_SEEN_PERSIST_INTERVAL_MS) {
            this.lastSeenPersistedAt.set(record.id, nowMs);
            void this.persistNow().catch(() => undefined);
        }
    }

    private isExpired(session: StoredMobileSession, nowMs: number): boolean {
        const expiresMs = Date.parse(session.expiresAt);
        return !Number.isFinite(expiresMs) || expiresMs <= nowMs;
    }

    private schedulePersist(): Promise<void> {
        this.wantedSave += 1;
        const run = async (): Promise<void> => {
            const save = this.wantedSave;
            const payload: StoredMobileSessionsFile = {
                version: 1,
                sessions: [...this.sessions.values()],
            };
            await writePrivateJsonAtomic(this.sessionsFile, payload);
            this.finishedSave = save;
        };
        const next = this.persistQueue.then(run, run);
        this.persistQueue = next.then(
            () => undefined,
            () => undefined,
        );
        return next;
    }

    private persistNow(): Promise<void> {
        return this.schedulePersist();
    }

    async flush(): Promise<void> {
        await this.persistQueue;
    }

    createPairingCode(origin: string): MobilePairCreateResponse {
        const nowMs = this.now();
        this.pruneExpiredCodes(nowMs);

        // Enforce max 5 active pairing codes by evicting oldest.
        while (this.pairingCodes.size >= MAX_ACTIVE_PAIRING_CODES) {
            let oldestKey: string | null = null;
            let oldestCreated = Infinity;
            for (const [key, entry] of this.pairingCodes) {
                if (entry.createdAtMs < oldestCreated) {
                    oldestCreated = entry.createdAtMs;
                    oldestKey = key;
                }
            }
            if (oldestKey === null) break;
            this.pairingCodes.delete(oldestKey);
        }

        let code = generatePairingCode();
        let hashBuf = sha256Buffer(code);
        let hashHex = hashBuf.toString("hex");
        while (this.pairingCodes.has(hashHex)) {
            code = generatePairingCode();
            hashBuf = sha256Buffer(code);
            hashHex = hashBuf.toString("hex");
        }
        const expiresAtMs = nowMs + PAIRING_CODE_TTL_MS;
        const expiresAt = new Date(expiresAtMs).toISOString();

        this.pairingCodes.set(hashHex, {
            hashHex,
            hashBuf,
            createdAtMs: nowMs,
            expiresAtMs,
            expiresAt,
        });

        return {
            code,
            url: formatPairingLink(origin.replace(/\/+$/u, ""), code),
            expiresAt,
        };
    }

    async exchangeCode(code: string, deviceName?: string): Promise<MobilePairExchangeResult> {
        const nowMs = this.now();

        // Sliding-window rate limit (10 attempts/min).
        this.exchangeAttempts = this.exchangeAttempts.filter(
            (ts) => nowMs - ts < EXCHANGE_RATE_LIMIT_WINDOW_MS,
        );
        if (this.exchangeAttempts.length >= EXCHANGE_RATE_LIMIT_MAX_ATTEMPTS) {
            return { ok: false, reason: "rate-limited" };
        }
        this.exchangeAttempts.push(nowMs);

        if (typeof code !== "string" || code.length === 0 || code.length > 256) {
            return { ok: false, reason: "invalid-code" };
        }

        this.pruneExpiredCodes(nowMs);

        // Constant-time match across active codes, then atomically consume BEFORE minting.
        const candidateHash = sha256Buffer(normalizePairCode(code));
        let matchedKey: string | null = null;
        for (const [key, entry] of this.pairingCodes) {
            if (
                entry.hashBuf.length === candidateHash.length &&
                timingSafeEqual(entry.hashBuf, candidateHash)
            ) {
                matchedKey = key;
            }
        }
        if (matchedKey === null) {
            return { ok: false, reason: "invalid-code" };
        }

        // Single-use atomic consume (synchronous before any await).
        this.pairingCodes.delete(matchedKey);

        const id = randomBytes(12).toString("base64url");
        const secret = randomBytes(32).toString("base64url");
        const token = `${id}.${secret}`;
        const tokenHash = sha256Buffer(secret).toString("hex");
        const createdAt = new Date(nowMs).toISOString();
        const expiresAt = new Date(nowMs + MOBILE_SESSION_TTL_MS).toISOString();

        const record: StoredMobileSession = {
            id,
            deviceName: sanitizeDeviceName(deviceName),
            tokenHash,
            createdAt,
            lastSeenAt: createdAt,
            expiresAt,
        };
        this.sessions.set(id, record);
        this.lastSeenPersistedAt.set(id, nowMs);

        await this.persistNow();

        return {
            ok: true,
            token,
            device: {
                id: record.id,
                deviceName: record.deviceName,
                createdAt: record.createdAt,
                lastSeenAt: record.lastSeenAt,
                expiresAt: record.expiresAt,
                connected: false,
            },
        };
    }

    verifyBearerToken(rawToken: string): VerifiedMobileSession | null {
        const parsed = parseToken(rawToken);
        if (!parsed) return null;

        const record = this.sessions.get(parsed.id);
        if (!record) return null;

        const nowMs = this.now();
        if (this.isExpired(record, nowMs)) {
            this.sessions.delete(parsed.id);
            this.lastSeenPersistedAt.delete(parsed.id);
            this.onRevokeDevice?.(parsed.id);
            void this.persistNow().catch(() => undefined);
            return null;
        }

        const expectedBuf = Buffer.from(record.tokenHash, "hex");
        const actualBuf = sha256Buffer(parsed.secret);
        if (expectedBuf.length !== actualBuf.length || !timingSafeEqual(expectedBuf, actualBuf)) {
            return null;
        }

        this.touch(record, nowMs);

        return {
            mobileSessionId: record.id,
            deviceName: record.deviceName,
            expiresAt: record.expiresAt,
        };
    }

    isSessionActive(mobileSessionId: string): boolean {
        const record = this.sessions.get(mobileSessionId);
        if (!record) return false;
        const nowMs = this.now();
        if (this.isExpired(record, nowMs)) {
            this.sessions.delete(mobileSessionId);
            this.lastSeenPersistedAt.delete(mobileSessionId);
            this.onRevokeDevice?.(mobileSessionId);
            void this.persistNow().catch(() => undefined);
            return false;
        }
        return true;
    }

    /**
     * Counts one authenticated request from the phone: like `isSessionActive`, then slides the
     * 90-day window. Only request handling may call this; broadcasts and other passive checks
     * use `isSessionActive` so traffic the phone never asked for cannot keep a pairing alive.
     */
    touchSession(mobileSessionId: string): boolean {
        if (!this.isSessionActive(mobileSessionId)) return false;
        const record = this.sessions.get(mobileSessionId);
        if (!record) return false;
        this.touch(record, this.now());
        return true;
    }

    getDeviceSummary(
        mobileSessionId: string,
        connectedIds?: ReadonlySet<string>,
    ): MobileDeviceSummary | null {
        if (!this.isSessionActive(mobileSessionId)) return null;
        const record = this.sessions.get(mobileSessionId);
        if (!record) return null;
        return {
            id: record.id,
            deviceName: record.deviceName,
            createdAt: record.createdAt,
            lastSeenAt: record.lastSeenAt,
            expiresAt: record.expiresAt,
            connected: connectedIds?.has(record.id) ?? false,
        };
    }

    listDevices(connectedIds?: ReadonlySet<string>): MobileDeviceSummary[] {
        const nowMs = this.now();
        let expiredAny = false;
        const result: MobileDeviceSummary[] = [];
        for (const [id, record] of [...this.sessions.entries()]) {
            if (this.isExpired(record, nowMs)) {
                this.sessions.delete(id);
                this.lastSeenPersistedAt.delete(id);
                this.onRevokeDevice?.(id);
                expiredAny = true;
                continue;
            }
            result.push({
                id: record.id,
                deviceName: record.deviceName,
                createdAt: record.createdAt,
                lastSeenAt: record.lastSeenAt,
                expiresAt: record.expiresAt,
                connected: connectedIds?.has(record.id) ?? false,
            });
        }
        if (expiredAny) {
            void this.persistNow().catch(() => undefined);
        }
        return result.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    }

    /**
     * A token is one phone: a pairing it had before stops being a target. Resolves only once it
     * is on disk, also when an earlier save failed: the phone then relies on the new key.
     */
    async setPush(
        mobileSessionId: string,
        { registration, alerts }: MobilePushRegisterPayload,
    ): Promise<void> {
        const record = this.isSessionActive(mobileSessionId)
            ? this.sessions.get(mobileSessionId)
            : undefined;
        if (!record) throw new Error("Mobile session has been revoked");
        const relay = registration?.relay;
        const isRefused =
            relay !== undefined &&
            sha256Buffer(relay.ticket).toString("hex") === record.refusedTicket;
        if (relay && !isRefused) record.refusedTicket = undefined;
        const push = {
            registration: registration && isRefused ? withoutRelay(registration) : registration,
            alerts,
        };
        let changed = !isDeepStrictEqual(record.push, push);
        record.push = push;
        const token = registration?.token;
        for (const other of this.sessions.values()) {
            if (!token || other === record || other.push?.registration?.token !== token) continue;
            other.push = { ...other.push, registration: null };
            changed = true;
        }
        if (changed || this.finishedSave < this.wantedSave) await this.persistNow();
    }

    hasRelayAccess(mobileSessionId: string): boolean {
        return this.sessions.get(mobileSessionId)?.push?.registration?.relay !== undefined;
    }

    /** The phones to notify. Asking doesn't count as the phone using its pairing. */
    pushTargets(): PushTarget[] {
        return [...this.sessions.values()].flatMap(({ id, deviceName, tokenHash, push }) =>
            push?.registration && this.isSessionActive(id)
                ? {
                      mobileSessionId: id,
                      deviceName,
                      registration: push.registration,
                      alerts: push.alerts,
                      groupKey: createHmac("sha256", tokenHash).update("push-group").digest("hex"),
                  }
                : [],
        );
    }

    lastPushError(mobileSessionId: string): string | null {
        return this.sessions.get(mobileSessionId)?.lastPushError ?? null;
    }

    /**
     * `sentTo` is what the notification went out with; the phone may have something new by now.
     * What became of a replaced ticket no longer matters.
     */
    async notePushResult(
        mobileSessionId: string,
        sentTo: { token: string; ticket?: string },
        result: PushSendResult,
    ): Promise<void> {
        const record = this.sessions.get(mobileSessionId);
        if (!record) return;
        const registration = record.push?.registration;
        if (sentTo.ticket !== undefined && registration?.relay?.ticket !== sentTo.ticket) return;
        const reason = result.ok ? undefined : result.reason;
        const error = result.ok ? undefined : result.message;
        if (record.push && registration) {
            if (reason === "bad-token" && registration.token === sentTo.token) {
                record.push = { ...record.push, registration: null };
            } else if (reason === "bad-ticket" && sentTo.ticket !== undefined) {
                record.push = { ...record.push, registration: withoutRelay(registration) };
                record.refusedTicket = sha256Buffer(sentTo.ticket).toString("hex");
            }
        }
        if (record.push?.registration === registration && record.lastPushError === error) return;
        record.lastPushError = error;
        await this.persistNow();
    }

    async revokeDevice(id: string): Promise<boolean> {
        const existed = this.sessions.delete(id);
        this.lastSeenPersistedAt.delete(id);
        // Always fire revocation callbacks synchronously before persisting so active
        // agent tokens and WebSockets are torn down immediately even if the session
        // was already removed from memory.
        this.onRevokeDevice?.(id);
        if (existed) {
            await this.persistNow();
        }
        return existed;
    }

    async revokeAll(): Promise<number> {
        const count = this.sessions.size;
        this.sessions.clear();
        this.lastSeenPersistedAt.clear();
        this.pairingCodes.clear();
        this.onRevokeAll?.();
        await this.persistNow();
        return count;
    }
}
