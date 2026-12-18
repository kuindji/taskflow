import {
    MSG,
    type SimDeviceInfo,
    type SimInputMessage,
    type SimPlatform,
    type SimStreamStateEvent,
    type SimTab,
    type SimTabListResponse,
    type SimTabOpenPayload,
    type TabScope,
    type WsEvent,
} from "@taskflow/shared";
import { randomUUID } from "crypto";
import {
    SimTabConflictError,
    SimTabInputError,
    SimUnavailableError,
    type SimDriverHandle,
    type SimFrame,
    type SimShutdownOptions,
} from "./types";

export interface SimStreamSubscriber {
    onFrame(frame: SimFrame): void;
    onState(event: SimStreamStateEvent): void;
    onClosed(): void;
}

export interface SimOwnerFilter {
    taskId?: string;
    taskIds?: readonly string[];
    projectId?: string;
}

export interface SimTabService {
    listDevices(platform?: SimPlatform): Promise<SimDeviceInfo[]>;
    list(filter?: { scope?: TabScope }): SimTabListResponse;
    get(id: string): SimTab | null;
    open(input: SimTabOpenPayload): Promise<SimTab>;
    close(id: string, opts?: SimShutdownOptions): Promise<boolean>;
    closeForOwner(owner: SimOwnerFilter): Promise<void>;
    closeAll(): Promise<void>;
    getLatestFrame(id: string): SimFrame | null;
    getStateEvent(id: string): SimStreamStateEvent | null;
    sendInput(id: string, msg: SimInputMessage): Promise<void>;
    subscribeStream(id: string, subscriber: SimStreamSubscriber): (() => void) | null;
}

export interface SimTabServiceDeps {
    broadcast: (event: WsEvent) => void;
    isOwnerActive: (scope: TabScope) => Promise<boolean>;
    listDevices: (platform?: SimPlatform) => Promise<SimDeviceInfo[]>;
    resolveDevice: (platform: SimPlatform, query: string) => Promise<SimDeviceInfo>;
    createDriver: (args: {
        tabId: string;
        platform: SimPlatform;
        deviceTarget: string;
        deviceName: string;
    }) => SimDriverHandle;
    ownerPollIntervalMs?: number;
    now?: () => number;
}

interface SimSession {
    tab: SimTab;
    targetKey: string;
    driver: SimDriverHandle;
    latestFrame: SimFrame | null;
    geometryEpoch: number;
    subscribers: Set<SimStreamSubscriber>;
    unsubFrame: () => void;
    unsubState: () => void;
    teardownPromise: Promise<void> | null;
    closing: boolean;
}

function scopesEqual(a: TabScope, b: TabScope): boolean {
    if (a.kind !== b.kind) return false;
    if (a.kind === "task" && b.kind === "task") return a.taskId === b.taskId;
    if (a.kind === "project" && b.kind === "project") return a.projectId === b.projectId;
    return true;
}

function matchesOwner(scope: TabScope, owner: SimOwnerFilter): boolean {
    if (scope.kind === "project" && owner.projectId && scope.projectId === owner.projectId) {
        return true;
    }
    if (scope.kind === "task") {
        if (owner.taskId && scope.taskId === owner.taskId) return true;
        if (owner.taskIds && owner.taskIds.includes(scope.taskId)) return true;
    }
    return false;
}

export function createSimTabService(deps: SimTabServiceDeps): SimTabService {
    const sessions = new Map<string, SimSession>();
    const reservedTargets = new Map<string, string>();
    const closingSessions = new Map<SimSession, Promise<void>>();
    const now = deps.now ?? (() => Date.now());
    const ownerPollIntervalMs = deps.ownerPollIntervalMs ?? 5000;

    let shuttingDown = false;
    let ownerPollTimer: ReturnType<typeof setInterval> | null = null;
    let ownerPollInFlight = false;

    function snapshotTab(tab: SimTab): SimTab {
        return { ...tab, scope: { ...tab.scope } };
    }

    function list(filter?: { scope?: TabScope }): SimTabListResponse {
        const tabs: SimTab[] = [];
        for (const session of sessions.values()) {
            if (filter?.scope && !scopesEqual(session.tab.scope, filter.scope)) continue;
            tabs.push(snapshotTab(session.tab));
        }
        return { tabs };
    }

    function broadcastList(): void {
        deps.broadcast({ type: MSG.SIM_TABS_LIST, payload: list() });
    }

    function makeStateEvent(session: SimSession): SimStreamStateEvent {
        return {
            type: "state",
            state: session.tab.state,
            width: session.tab.width,
            height: session.tab.height,
            rotation: session.tab.rotation,
            geometryEpoch: session.geometryEpoch,
            deviceId: session.tab.deviceId,
            ...(session.tab.error ? { error: session.tab.error } : {}),
        };
    }

    function broadcastSessionState(session: SimSession): void {
        const ev = makeStateEvent(session);
        for (const sub of session.subscribers) sub.onState(ev);
    }

    function updateOwnerPollTimer(): void {
        const hasScopedTab = Array.from(sessions.values()).some((s) => s.tab.scope.kind !== "master");
        if (hasScopedTab && !shuttingDown && ownerPollIntervalMs > 0) {
            if (!ownerPollTimer) {
                ownerPollTimer = setInterval(() => {
                    void pollOwners();
                }, ownerPollIntervalMs);
                ownerPollTimer.unref?.();
            }
        } else if (ownerPollTimer) {
            clearInterval(ownerPollTimer);
            ownerPollTimer = null;
        }
    }

    async function pollOwners(): Promise<void> {
        if (ownerPollInFlight || shuttingDown) return;
        ownerPollInFlight = true;
        try {
            const current = Array.from(sessions.values());
            for (const session of current) {
                if (shuttingDown || session.closing || session.tab.scope.kind === "master") continue;
                try {
                    const active = await deps.isOwnerActive(session.tab.scope);
                    if (!active && !session.closing) {
                        void teardown(session);
                    }
                } catch {
                    // Transient read error; retry next tick
                }
            }
        } finally {
            ownerPollInFlight = false;
        }
    }

    function teardown(session: SimSession, opts?: SimShutdownOptions): Promise<void> {
        if (session.teardownPromise) {
            // Tighten the deadline on an already-closing driver (e.g. backend quit arrives mid-close)
            if (opts?.deadlineMs !== undefined) {
                void session.driver.shutdown({ deadlineMs: opts.deadlineMs });
            }
            return session.teardownPromise;
        }

        session.closing = true;
        const wasVisible = sessions.delete(session.tab.id);
        session.unsubFrame();
        session.unsubState();
        updateOwnerPollTimer();

        for (const sub of session.subscribers) {
            sub.onClosed();
        }
        session.subscribers.clear();

        if (wasVisible) {
            broadcastList();
        }

        const promise = (async () => {
            try {
                await session.driver.shutdown(opts);
            } finally {
                if (reservedTargets.get(session.targetKey) === session.tab.id) {
                    reservedTargets.delete(session.targetKey);
                }
                closingSessions.delete(session);
            }
        })();

        session.teardownPromise = promise;
        closingSessions.set(session, promise);
        return promise;
    }

    async function open(input: SimTabOpenPayload): Promise<SimTab> {
        if (shuttingDown) {
            throw new SimUnavailableError("Backend is shutting down");
        }
        if (input.platform !== "ios" && input.platform !== "android") {
            throw new SimTabInputError(`Unsupported simulator platform "${String(input.platform)}"`);
        }
        const deviceQuery = typeof input.device === "string" ? input.device.trim() : "";
        if (!deviceQuery) {
            throw new SimTabInputError("Missing simulator device identifier");
        }
        if (!(await deps.isOwnerActive(input.scope))) {
            throw new SimTabInputError("Target task or project is not active");
        }

        const resolved = await deps.resolveDevice(input.platform, deviceQuery);

        // Recheck owner eligibility after async device discovery, then synchronously
        // check `shuttingDown` and reserve the target with zero awaits in between.
        if (!(await deps.isOwnerActive(input.scope))) {
            throw new SimTabInputError("Target task or project is no longer active");
        }
        if (shuttingDown) {
            throw new SimUnavailableError("Backend is shutting down");
        }

        const targetKey = `${input.platform}:${resolved.id.toLowerCase()}`;
        const existingTabId = reservedTargets.get(targetKey);
        if (existingTabId) {
            throw new SimTabConflictError(
                `Simulator "${resolved.name}" (${resolved.id}) is already open or closing in tab ${existingTabId}`,
            );
        }

        const tabId = randomUUID();
        reservedTargets.set(targetKey, tabId);

        const label = input.label?.trim() || resolved.name;
        const tab: SimTab = {
            id: tabId,
            scope: { ...input.scope },
            platform: input.platform,
            label,
            deviceName: resolved.name,
            deviceTarget: resolved.id,
            deviceId: input.platform === "ios" ? resolved.id : "",
            state: "booting",
            width: 0,
            height: 0,
            rotation: 0,
            createdAt: new Date(now()).toISOString(),
        };

        const driver = deps.createDriver({
            tabId,
            platform: input.platform,
            deviceTarget: resolved.id,
            deviceName: resolved.name,
        });

        const session: SimSession = {
            tab,
            targetKey,
            driver,
            latestFrame: null,
            geometryEpoch: 0,
            subscribers: new Set(),
            unsubFrame: () => {},
            unsubState: () => {},
            teardownPromise: null,
            closing: false,
        };

        session.unsubFrame = driver.onFrame((frame) => {
            if (session.closing) return;
            session.latestFrame = frame;
            session.geometryEpoch = frame.geometryEpoch;
            let metaChanged = false;
            if (
                session.tab.width !== frame.width ||
                session.tab.height !== frame.height ||
                session.tab.rotation !== frame.rotation
            ) {
                session.tab.width = frame.width;
                session.tab.height = frame.height;
                session.tab.rotation = frame.rotation;
                metaChanged = true;
            }
            for (const sub of session.subscribers) sub.onFrame(frame);
            if (metaChanged) {
                broadcastSessionState(session);
                broadcastList();
            }
        });

        session.unsubState = driver.onStateChange((state, info) => {
            if (session.closing) return;
            if (info?.deviceId) session.tab.deviceId = info.deviceId;
            if (info?.width !== undefined) session.tab.width = info.width;
            if (info?.height !== undefined) session.tab.height = info.height;
            if (info?.rotation !== undefined) session.tab.rotation = info.rotation;
            if (info?.geometryEpoch !== undefined) session.geometryEpoch = info.geometryEpoch;

            if (state === "closed") {
                void teardown(session);
                return;
            }
            session.tab.state = state;
            session.tab.error = info?.error;
            broadcastSessionState(session);
            broadcastList();
        });

        sessions.set(tabId, session);
        updateOwnerPollTimer();
        broadcastList();

        try {
            const started = await driver.start();
            if (session.closing) {
                await teardown(session);
                throw new SimUnavailableError("Simulator tab was closed while booting");
            }
            session.tab.deviceId = started.deviceId;
            if (started.width > 0) session.tab.width = started.width;
            if (started.height > 0) session.tab.height = started.height;
            session.tab.rotation = started.rotation;
            session.tab.state = "ready";
            session.tab.error = undefined;
            broadcastSessionState(session);
            broadcastList();
            return snapshotTab(session.tab);
        } catch (error) {
            await teardown(session);
            throw error;
        }
    }

    async function close(id: string, opts?: SimShutdownOptions): Promise<boolean> {
        const session = sessions.get(id);
        if (!session) return false;
        await teardown(session, opts);
        return true;
    }

    async function closeForOwner(owner: SimOwnerFilter): Promise<void> {
        const matching = Array.from(sessions.values()).filter((s) =>
            matchesOwner(s.tab.scope, owner),
        );
        if (matching.length === 0) return;
        await Promise.allSettled(matching.map((s) => teardown(s)));
    }

    async function closeAll(): Promise<void> {
        shuttingDown = true;
        if (ownerPollTimer) {
            clearInterval(ownerPollTimer);
            ownerPollTimer = null;
        }
        const deadlineMs = now() + 5500;
        const targets = new Set<SimSession>([
            ...sessions.values(),
            ...closingSessions.keys(),
        ]);
        if (targets.size === 0) return;
        const promises = Array.from(targets).map((s) => teardown(s, { deadlineMs }));
        await Promise.race([
            Promise.allSettled(promises),
            Bun.sleep(Math.max(500, deadlineMs - now() + 250)),
        ]);
    }

    return {
        listDevices: (platform) => deps.listDevices(platform),
        list,
        get(id) {
            const session = sessions.get(id);
            return session ? snapshotTab(session.tab) : null;
        },
        open,
        close,
        closeForOwner,
        closeAll,
        getLatestFrame(id) {
            return sessions.get(id)?.latestFrame ?? null;
        },
        getStateEvent(id) {
            const session = sessions.get(id);
            return session ? makeStateEvent(session) : null;
        },
        async sendInput(id, msg) {
            const session = sessions.get(id);
            if (!session || session.closing) return;
            await session.driver.sendInput(msg);
        },
        subscribeStream(id, subscriber) {
            const session = sessions.get(id);
            if (!session || session.closing) return null;
            session.subscribers.add(subscriber);
            return () => {
                session.subscribers.delete(subscriber);
            };
        },
    };
}
