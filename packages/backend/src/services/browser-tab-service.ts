import { randomUUID } from "crypto";
import {
    MSG,
    browserTabLabel,
    type BrowserHostEvent,
    type BrowserHostHeartbeat,
    type BrowserTab,
    type BrowserTabListResponse,
    type BrowserTabOpenPayload,
    type BrowserTabScope,
    type WsEvent,
} from "@taskflow/shared";
import type { BrowserHostClient } from "./browser-host-client";
import {
    BrowserHostUnavailableError,
    BrowserTabInputError,
    BrowserTabNotFoundError,
} from "./browser-tab-errors";
import type { BrowserTabStore } from "./browser-tab-store";

interface BrowserTabService {
    list(filter?: { scope?: BrowserTabScope }): BrowserTabListResponse;
    get(id: string): BrowserTab | null;
    open(input: BrowserTabOpenPayload): Promise<BrowserTab>;
    openChild(parentId: string, url: string): Promise<{ tab: BrowserTab; targetId: string }>;
    close(id: string): Promise<boolean>;
    closeForOwner(owner: { taskId: string } | { projectId: string }): Promise<void>;
    ensureLoaded(id: string): Promise<{ targetId: string; debugPort: number }>;
    resolveTarget(targetId: string, opts?: { waitMs?: number }): Promise<{ tabId: string } | null>;
    tabIdForTarget(targetId: string): string | null;
    familyOf(rootTabId: string): Set<string>;
    addAgentConnection(id: string, delta: 1 | -1): void;
    hostHeartbeat(hb: BrowserHostHeartbeat): void;
    hostEvent(ev: BrowserHostEvent): Promise<void>;
    hostAvailable(): boolean;
    subscribeTabGone(cb: (tabId: string) => void): () => void;
    init(): Promise<void>;
}

interface BrowserTabServiceDeps {
    store: BrowserTabStore;
    hostClient: BrowserHostClient;
    broadcast: (event: WsEvent) => void;
    isOwnerActive: (scope: BrowserTabScope) => Promise<boolean>;
    now?: () => number;
    schedule?: (fn: () => void, ms: number) => () => void;
}

const HOST_STALE_MS = 15000;

function sameScope(left: BrowserTabScope, right: BrowserTabScope): boolean {
    if (left.kind !== right.kind) return false;
    if (left.kind === "task" && right.kind === "task") return left.taskId === right.taskId;
    if (left.kind === "project" && right.kind === "project")
        return left.projectId === right.projectId;
    return left.kind === "master" && right.kind === "master";
}

function createBrowserTabService(deps: BrowserTabServiceDeps): BrowserTabService {
    const { store, hostClient, broadcast } = deps;
    const now = deps.now ?? Date.now;
    const schedule =
        deps.schedule ??
        ((fn, ms) => {
            const timer = setTimeout(fn, ms);
            return () => clearTimeout(timer);
        });
    const tabs = new Map<string, BrowserTab>();
    const targets = new Map<string, string>();
    const tabTargets = new Map<string, string>();
    // Tabs being closed: no new child may attach to a closing tab.
    const closing = new Set<string>();
    // Loaded by an ensure and not yet listed by a heartbeat. The heartbeat in flight during
    // an ensure was built before the view existed, so one miss is not proof the view is gone.
    const unconfirmed = new Set<string>();
    const goneListeners = new Set<(tabId: string) => void>();
    const targetWaiters = new Map<string, Set<(tabId: string | null) => void>>();
    let host: { controlUrl: string; debugPort: number; lastSeen: number } | null = null;
    let appTargetIds = new Set<string>();
    let cancelStaleness: (() => void) | undefined;

    function hostAvailable(): boolean {
        return host !== null && now() - host.lastSeen <= HOST_STALE_MS;
    }
    function requireHost() {
        if (!host || !hostAvailable()) throw new BrowserHostUnavailableError();
        return host;
    }
    function list(filter?: { scope?: BrowserTabScope }): BrowserTabListResponse {
        return {
            tabs: [...tabs.values()]
                .filter((tab) => !filter?.scope || sameScope(tab.scope, filter.scope))
                .map((tab) => ({ ...tab })),
            hostAvailable: hostAvailable(),
        };
    }
    function publish(): void {
        broadcast({ type: MSG.BROWSER_TABS_LIST, payload: list() });
    }
    function forgetTarget(tabId: string): void {
        const old = tabTargets.get(tabId);
        if (old) targets.delete(old);
        tabTargets.delete(tabId);
    }
    function setTarget(tabId: string, targetId: string): void {
        forgetTarget(tabId);
        tabTargets.set(tabId, targetId);
        targets.set(targetId, tabId);
        for (const resolve of targetWaiters.get(targetId) ?? []) resolve(tabId);
    }
    function tabGone(tabId: string): void {
        for (const listener of goneListeners) listener(tabId);
    }
    function newTab(
        id: string,
        scope: BrowserTabScope,
        url: string,
        parentId?: string,
        label?: string,
    ): BrowserTab {
        return {
            id,
            scope,
            url,
            label: label ?? browserTabLabel(url),
            ...(parentId ? { parentId } : {}),
            createdAt: new Date(now()).toISOString(),
            loaded: false,
            agentConnections: 0,
        };
    }
    function familyOf(rootTabId: string): Set<string> {
        const family = new Set<string>();
        if (!tabs.has(rootTabId)) return family;
        family.add(rootTabId);
        for (const id of family) {
            for (const tab of tabs.values()) {
                if (tab.parentId === id) family.add(tab.id);
            }
        }
        return family;
    }
    function finalizeDrop(tabId: string): void {
        const existed = tabs.delete(tabId);
        closing.delete(tabId);
        unconfirmed.delete(tabId);
        forgetTarget(tabId);
        if (existed) tabGone(tabId);
    }
    async function closeTab(id: string, tellHost: boolean): Promise<boolean> {
        const tab = tabs.get(id);
        if (!tab || closing.has(id)) return false;
        let firstError: unknown;
        let failed = false;
        closing.add(id);
        const promoted: BrowserTab[] = [];
        for (const child of tabs.values()) {
            if (child.parentId !== id) continue;
            if (tab.parentId) {
                child.parentId = tab.parentId;
            } else {
                delete child.parentId;
                promoted.push(child);
            }
        }
        if (tellHost && tab.loaded && hostAvailable() && host) {
            await hostClient.close(host.controlUrl, id).catch(() => {});
        }
        for (const child of promoted) {
            if (tabs.get(child.id) !== child) continue;
            try {
                await store.put(child);
                if (tabs.get(child.id) !== child) await store.remove(child.id);
            } catch (error) {
                if (!failed) firstError = error;
                failed = true;
            }
        }
        try {
            await store.remove(id);
        } catch (error) {
            if (!failed) firstError = error;
            failed = true;
        }
        finalizeDrop(id);
        publish();
        if (failed) throw firstError;
        return true;
    }
    async function closeScope(scope: BrowserTabScope): Promise<void> {
        const inScope = new Set(
            [...tabs.values()].filter((tab) => sameScope(tab.scope, scope)).map((tab) => tab.id),
        );
        if (inScope.size === 0) return;
        const ordered: string[] = [];
        const visited = new Set<string>();
        const visit = (id: string) => {
            if (visited.has(id) || !inScope.has(id)) return;
            visited.add(id);
            for (const tab of tabs.values()) {
                if (tab.parentId === id) visit(tab.id);
            }
            ordered.push(id);
        };
        for (const id of inScope) visit(id);
        let firstError: unknown;
        let failed = false;
        for (const tabId of ordered) closing.add(tabId);
        for (const tabId of ordered) {
            const tab = tabs.get(tabId);
            if (tab?.loaded && hostAvailable() && host) {
                await hostClient.close(host.controlUrl, tabId).catch(() => {});
            }
            try {
                await store.remove(tabId);
            } catch (error) {
                if (!failed) firstError = error;
                failed = true;
            }
            finalizeDrop(tabId);
        }
        publish();
        if (failed) throw firstError;
    }
    async function load(tab: BrowserTab): Promise<{ targetId: string; debugPort: number }> {
        const liveHost = requireHost();
        const { targetId } = await hostClient.ensure(liveHost.controlUrl, {
            tabId: tab.id,
            url: tab.url,
            ...(tab.parentId ? { parentId: tab.parentId } : {}),
        });
        if (tabs.get(tab.id) !== tab) {
            // Closed while the host was creating the view, so close skipped the host.
            void hostClient.close(liveHost.controlUrl, tab.id).catch(() => {});
            throw new BrowserTabNotFoundError("Browser tab not found");
        }
        tab.loaded = true;
        setTarget(tab.id, targetId);
        unconfirmed.add(tab.id);
        return { targetId, debugPort: liveHost.debugPort };
    }
    function checkStaleness(): void {
        if (!host) return;
        if (hostAvailable()) {
            // Availability includes the exact 15000 ms boundary.
            cancelStaleness = schedule(checkStaleness, HOST_STALE_MS - (now() - host.lastSeen) + 1);
            return;
        }
        host = null;
        targets.clear();
        tabTargets.clear();
        unconfirmed.clear();
        for (const tab of tabs.values()) {
            if (!tab.loaded) continue;
            tab.loaded = false;
            tabGone(tab.id);
        }
        publish();
    }
    function closeUnknown(tabId: string): void {
        if (host) void hostClient.close(host.controlUrl, tabId).catch(() => {});
    }

    return {
        list,
        get: (id) => {
            const tab = tabs.get(id);
            return tab ? { ...tab } : null;
        },
        hostAvailable,
        familyOf,
        tabIdForTarget: (targetId) => targets.get(targetId) ?? null,
        subscribeTabGone(cb) {
            goneListeners.add(cb);
            return () => {
                goneListeners.delete(cb);
            };
        },
        async init() {
            for (const tab of await store.list()) {
                if (!(await deps.isOwnerActive(tab.scope))) {
                    await store.remove(tab.id);
                    continue;
                }
                tabs.set(tab.id, { ...tab, loaded: false, agentConnections: 0 });
            }
        },
        async open(input) {
            if (typeof input.url !== "string" || !input.url.trim()) {
                throw new BrowserTabInputError(
                    "Field 'url' is required and must be a non-empty string",
                );
            }
            requireHost();
            const tab = newTab(randomUUID(), input.scope, input.url, undefined, input.label);
            // Registered before the write, so owner cleanup during it closes this tab too.
            tabs.set(tab.id, tab);
            try {
                await store.put(tab);
                if (tabs.get(tab.id) !== tab)
                    throw new BrowserTabNotFoundError("Browser tab not found");
                await load(tab);
            } catch (error) {
                tabs.delete(tab.id);
                forgetTarget(tab.id);
                await store.remove(tab.id);
                throw error;
            }
            publish();
            return { ...tab };
        },
        async openChild(parentId, url) {
            const parent = tabs.get(parentId);
            if (!parent || closing.has(parentId))
                throw new BrowserTabNotFoundError("Browser tab not found");
            requireHost();
            const tab = newTab(randomUUID(), parent.scope, url, parentId);
            tabs.set(tab.id, tab);
            try {
                const { targetId } = await load(tab);
                publish();
                return { tab: { ...tab }, targetId };
            } catch (error) {
                tabs.delete(tab.id);
                forgetTarget(tab.id);
                throw error;
            }
        },
        close: (id) => closeTab(id, true),
        async closeForOwner(owner) {
            const scope: BrowserTabScope =
                "taskId" in owner
                    ? { kind: "task", taskId: owner.taskId }
                    : { kind: "project", projectId: owner.projectId };
            await closeScope(scope);
        },
        async ensureLoaded(id) {
            const tab = tabs.get(id);
            if (!tab) throw new BrowserTabNotFoundError("Browser tab not found");
            if (!tab.loaded && tab.parentId) {
                await closeTab(id, true);
                throw new BrowserTabNotFoundError("Browser tab not found");
            }
            const liveHost = requireHost();
            const targetId = tabTargets.get(id);
            if (tab.loaded && targetId) return { targetId, debugPort: liveHost.debugPort };
            const result = await load(tab);
            publish();
            return result;
        },
        async resolveTarget(targetId, { waitMs = 2000 } = {}) {
            if (appTargetIds.has(targetId)) return null;
            const tabId = targets.get(targetId);
            if (tabId) return { tabId };
            if (waitMs <= 0) return null;
            return new Promise<{ tabId: string } | null>((resolve) => {
                const waiters = targetWaiters.get(targetId) ?? new Set();
                targetWaiters.set(targetId, waiters);
                const finish = (id: string | null) => {
                    cancel();
                    waiters.delete(finish);
                    if (waiters.size === 0) targetWaiters.delete(targetId);
                    resolve(id ? { tabId: id } : null);
                };
                waiters.add(finish);
                const cancel = schedule(() => finish(null), waitMs);
            });
        },
        addAgentConnection(id, delta) {
            const tab = tabs.get(id);
            if (!tab) return;
            const count = Math.max(0, tab.agentConnections + delta);
            if (count === tab.agentConnections) return;
            tab.agentConnections = count;
            publish();
        },
        hostHeartbeat(hb) {
            if (typeof hb !== "object" || hb === null) {
                throw new BrowserTabInputError("Invalid browser host heartbeat");
            }
            if (typeof hb.controlUrl !== "string") {
                throw new BrowserTabInputError("Invalid browser host controlUrl");
            }
            let parsedControl: URL;
            try {
                parsedControl = new URL(hb.controlUrl);
            } catch {
                throw new BrowserTabInputError("Invalid browser host controlUrl");
            }
            const hostName = parsedControl.hostname.toLowerCase();
            if (
                (parsedControl.protocol !== "http:" && parsedControl.protocol !== "https:") ||
                (hostName !== "127.0.0.1" &&
                    hostName !== "localhost" &&
                    hostName !== "::1" &&
                    hostName !== "[::1]")
            ) {
                throw new BrowserTabInputError("Browser host controlUrl must target loopback");
            }
            if (
                typeof hb.debugPort !== "number" ||
                !Number.isInteger(hb.debugPort) ||
                hb.debugPort < 1 ||
                hb.debugPort > 65535
            ) {
                throw new BrowserTabInputError("Invalid browser host debugPort");
            }
            if (!Array.isArray(hb.appTargetIds) || !Array.isArray(hb.loaded)) {
                throw new BrowserTabInputError("Invalid browser host heartbeat arrays");
            }
            const before = JSON.stringify(list());
            host = { controlUrl: hb.controlUrl, debugPort: hb.debugPort, lastSeen: now() };
            appTargetIds = new Set(hb.appTargetIds);
            let unknown = hb.loaded.filter((entry) => !tabs.has(entry.tabId));
            for (;;) {
                const remaining: typeof unknown = [];
                for (const entry of unknown) {
                    const parent =
                        entry.parentId && !closing.has(entry.parentId)
                            ? tabs.get(entry.parentId)
                            : undefined;
                    if (parent)
                        tabs.set(
                            entry.tabId,
                            newTab(entry.tabId, parent.scope, entry.url, parent.id),
                        );
                    else remaining.push(entry);
                }
                if (remaining.length === unknown.length) {
                    for (const entry of remaining) closeUnknown(entry.tabId);
                    break;
                }
                unknown = remaining;
            }
            const loaded = new Map(hb.loaded.map((entry) => [entry.tabId, entry]));
            const ensuredTargets = new Map(
                [...unconfirmed].map((tabId) => [tabId, tabTargets.get(tabId)]),
            );
            targets.clear();
            tabTargets.clear();
            for (const tab of tabs.values()) {
                const entry = loaded.get(tab.id);
                const ensuredTarget = ensuredTargets.get(tab.id);
                unconfirmed.delete(tab.id);
                if (!entry && ensuredTarget) {
                    setTarget(tab.id, ensuredTarget);
                    continue;
                }
                if (!entry) {
                    const wasLoaded = tab.loaded;
                    tab.loaded = false;
                    if (wasLoaded) tabGone(tab.id);
                    continue;
                }
                // A view whose first load hasn't committed reports no url yet.
                const url = entry.url || tab.url;
                const changed = tab.url !== url || tab.title !== entry.title;
                tab.loaded = true;
                tab.url = url;
                tab.title = entry.title;
                setTarget(tab.id, entry.targetId);
                if (changed && !tab.parentId && !closing.has(tab.id)) {
                    void store.put(tab).catch((error: unknown) => {
                        console.error("Failed to save browser tab heartbeat", error);
                    });
                }
            }
            for (const targetId of appTargetIds) {
                for (const resolve of targetWaiters.get(targetId) ?? []) resolve(null);
            }
            cancelStaleness?.();
            cancelStaleness = schedule(checkStaleness, HOST_STALE_MS);
            if (before !== JSON.stringify(list())) publish();
        },
        async hostEvent(ev) {
            if (typeof ev !== "object" || ev === null || typeof ev.tabId !== "string") {
                throw new BrowserTabInputError("Invalid browser host event");
            }
            if (ev.type === "closed") {
                if (closing.has(ev.tabId)) return;
                if (!(await closeTab(ev.tabId, false))) await store.remove(ev.tabId);
                return;
            }
            if (ev.type === "child-opened") {
                const parent = tabs.get(ev.parentId);
                if (!parent || closing.has(ev.parentId)) {
                    closeUnknown(ev.tabId);
                    return;
                }
                const before = JSON.stringify(list());
                const tab =
                    tabs.get(ev.tabId) ?? newTab(ev.tabId, parent.scope, ev.url, ev.parentId);
                tab.url = ev.url;
                tab.loaded = true;
                tabs.set(tab.id, tab);
                setTarget(tab.id, ev.targetId);
                if (before !== JSON.stringify(list())) publish();
                return;
            }
            if (ev.type !== "navigated") {
                throw new BrowserTabInputError("Invalid browser host event type");
            }
            const tab = tabs.get(ev.tabId);
            if (!tab || closing.has(ev.tabId)) return;
            tab.url = ev.url;
            tab.title = ev.title;
            if (!tab.parentId) await store.put(tab);
            publish();
        },
    };
}

export { createBrowserTabService };
export type { BrowserTabService };
