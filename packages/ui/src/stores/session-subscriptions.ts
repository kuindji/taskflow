import type {
    MasterSessionsListResponse,
    SdkPendingRequestsChangedEvent,
    SessionStatusEvent,
    TabScope,
    TerminalOutputEvent,
    SessionExitedEvent,
    SessionStatus,
    UnseenOutcome,
} from "@taskflow/shared";
import { displaySessionStatus, MSG } from "@taskflow/shared";
import { useSdkSessionStore } from "@taskflow/session-ui";
import { onBackendReady } from "@/lib/backend-ready";
import { getPrimary, onEvent, onPrimaryChange } from "@/lib/connection-registry";
import { useTaskStore } from "./task-store";
import { useUIStore } from "./ui-store";
import {
    getProjectWorkspaceKey,
    getTaskWorkspaceKey,
    MASTER_WORKSPACE_KEY,
} from "@/hooks/useActiveWorkspace";
import {
    exitedSessions,
    usesTerminalActivityStatus,
    getSessionTab,
    setWindowFocused,
} from "./session-helpers";
import {
    isUserInteracting,
    clearActivityTimer,
    forgetSession,
    noteSessionBackend,
    noteSdkStatusSession,
    scheduleActivityTimeout,
    settleInactiveSession,
} from "./session-activity";
import { useBrowserTabStore } from "./browser-tab-store";
import { useMarkdownInputStore } from "./markdown-input-store";
import { syncBrowserTabs } from "./browser-tab-sync";
import { useSimTabStore } from "./sim-tab-store";
import { dropForeignMasterSimTabs, rekeySimTabs, syncSimTabs } from "./sim-tab-sync";
import { registerBackendRekey } from "./store-reset";
import { initSdkSessionVisits } from "./sdk-session-visits";
import type { PendingRequests, Tab } from "./session-helpers";

interface SessionStoreApi {
    getState(): {
        tabsByWorkspace: Record<string, Tab[]>;
        activeTabByWorkspace: Record<string, string>;
        sessionStatus: Partial<Record<string, SessionStatus>>;
        pendingRequestsBySession?: Record<string, PendingRequests>;
        sdkOutcomes?: Record<string, UnseenOutcome>;
        setSessionStatus(
            sessionId: string,
            status?: SessionStatus | null,
            outcome?: UnseenOutcome | null,
        ): void;
        setPendingRequests?(sessionId: string, pending: PendingRequests): void;
        fetchPendingRequests?(backendId: string): Promise<void>;
        setActiveTab(workspaceKey: string, tabId: string): void;
        addTab(workspaceKey: string, tab: Tab): void;
        syncWithMasterSessions(
            backendId: string,
            sessions: { id: string; type: Tab["type"]; label?: string; trayExclude?: boolean }[],
        ): void;
    };
    setState(
        partial:
            | Partial<{
                  sessionStatus: Partial<Record<string, SessionStatus>>;
                  pendingRequestsBySession: Record<string, PendingRequests>;
                  sdkOutcomes: Record<string, UnseenOutcome>;
                  tabsByWorkspace: Record<string, Tab[]>;
                  activeTabByWorkspace: Record<string, string>;
              }>
            | ((
                  state: ReturnType<SessionStoreApi["getState"]>,
              ) => Partial<ReturnType<SessionStoreApi["getState"]>>),
    ): void;
    subscribe(
        listener: (
            state: ReturnType<SessionStoreApi["getState"]>,
            prevState: ReturnType<SessionStoreApi["getState"]>,
        ) => void,
    ): () => void;
}

/**
 * Makes the first tab of the workspace (and its right pane) that waits on the user active:
 * an SDK session with open requests first, else any session needing attention.
 */
function switchToStatusTab(
    sessionStore: ReturnType<SessionStoreApi["getState"]>,
    workspaceKey: string,
): void {
    const pending = sessionStore.pendingRequestsBySession ?? {};
    for (const key of [workspaceKey, `${workspaceKey}:right`]) {
        const tabs = sessionStore.tabsByWorkspace[key] ?? [];
        const target =
            tabs.find(
                (tab) =>
                    tab.sessionId &&
                    displaySessionStatus(
                        sessionStore.sessionStatus[tab.sessionId],
                        tab.sessionMode,
                        pending[tab.sessionId]?.count ?? 0,
                    ) === "input",
            ) ??
            tabs.find(
                (tab) => tab.sessionId && sessionStore.sessionStatus[tab.sessionId] === "attention",
            );
        if (target) sessionStore.setActiveTab(key, target.id);
    }
}

// --- Tray icon state aggregation ---

let lastTrayState: string | null | undefined = undefined;

function syncTrayState(
    state: { sessionStatus: Partial<Record<string, SessionStatus>> },
    store: SessionStoreApi,
): void {
    let aggregate: string | null = null;
    let hasWorking = false;

    for (const [sessionId, status] of Object.entries(state.sessionStatus)) {
        if (getSessionTab(sessionId, store.getState)?.trayExclude) continue;
        if (status === "attention") {
            aggregate = "attention";
            break;
        }
        if (status === "working") hasWorking = true;
    }

    if (!aggregate && hasWorking) aggregate = "working";

    if (aggregate !== lastTrayState) {
        lastTrayState = aggregate;
        window.taskflow?.sendTrayState(aggregate);
    }
}

// --- Window focus tracking ---

function onWindowFocusChanged(focused: boolean, store: SessionStoreApi): void {
    setWindowFocused(focused);
    if (focused) {
        // Re-settle all sessions: clears attention on the currently visible tab,
        // except SDK sessions whose status is driven authoritatively by backend events.
        const state = store.getState();
        for (const sessionId of Object.keys(state.sessionStatus)) {
            if (state.sessionStatus[sessionId] === "attention") {
                if (getSessionTab(sessionId, store.getState)?.sessionMode === "sdk") {
                    continue;
                }
                settleInactiveSession(sessionId, store.getState);
            }
        }
    }
}

function tabScopeWorkspaceKey(backendId: string, scope: TabScope): string | null {
    if (scope.kind === "task") return getTaskWorkspaceKey(scope.taskId);
    if (scope.kind === "project") return getProjectWorkspaceKey(scope.projectId);
    // The "master" workspace key is a singleton and belongs to primary alone.
    return backendId === getPrimary() ? MASTER_WORKSPACE_KEY : null;
}

function initSessionSubscriptions(store: SessionStoreApi): void {
    // Every attached machine's sessions report here. Session ids are UUIDs, so
    // the status map is flat; the owner is noted so a detach can clear them.

    // Track terminal output → working / attention status
    const _unsubTerminalOutput = onEvent(MSG.TERMINAL_OUTPUT, (payload, backendId) => {
        if (!payload || typeof payload !== "object" || !("sessionId" in payload)) return;
        const { sessionId } = payload as TerminalOutputEvent;
        noteSessionBackend(sessionId, backendId);

        const state = store.getState();
        const currentStatus = state.sessionStatus[sessionId];

        // "initializing" is only set for claude/codex sessions, so terminal
        // output is a reliable signal the agent has started — transition
        // immediately without requiring the tab to exist in the store yet.
        if (currentStatus === "initializing") {
            state.setSessionStatus(sessionId, "working");
            scheduleActivityTimeout(sessionId, store.getState);
            return;
        }

        if (isUserInteracting(sessionId)) return;
        if (!usesTerminalActivityStatus(sessionId, store.getState)) return;

        if (currentStatus !== "working") {
            state.setSessionStatus(sessionId, "working");
        }

        scheduleActivityTimeout(sessionId, store.getState);
    });

    const _unsubSessionStatus = onEvent(MSG.SESSION_STATUS, (payload, backendId) => {
        if (
            !payload ||
            typeof payload !== "object" ||
            !("sessionId" in payload) ||
            !("status" in payload)
        ) {
            return;
        }

        const event = payload as SessionStatusEvent;
        const { sessionId, status, mode } = event;
        noteSessionBackend(sessionId, backendId);
        // An event without the `outcome` key comes from an older backend: leave outcomes alone.
        let outcome: UnseenOutcome | null | undefined;
        if ("outcome" in event) {
            outcome = event.outcome ? { id: event.outcome, at: event.outcomeAt ?? null } : null;
        }
        store.getState().setSessionStatus(sessionId, status, outcome);

        const isSdk =
            mode === "sdk" || getSessionTab(sessionId, store.getState)?.sessionMode === "sdk";
        if (mode === "sdk") noteSdkStatusSession(sessionId);

        if (!isSdk && status === "working") {
            scheduleActivityTimeout(sessionId, store.getState);
            return;
        }

        clearActivityTimer(sessionId);
    });

    const _unsubPendingRequests = onEvent(
        MSG.SDK_PENDING_REQUESTS_CHANGED,
        (payload, backendId) => {
            if (
                !payload ||
                typeof payload !== "object" ||
                !("sessionId" in payload) ||
                !("count" in payload)
            ) {
                return;
            }
            const { sessionId, count, kind, since, approval } =
                payload as SdkPendingRequestsChangedEvent;
            if (typeof sessionId !== "string" || typeof count !== "number") return;
            noteSessionBackend(sessionId, backendId);
            store.getState().setPendingRequests?.(sessionId, {
                backendId,
                count,
                kind: kind ?? null,
                since: since ?? null,
                approval,
            });
        },
    );

    const _unsubBackendReady = onBackendReady((backendId) => {
        void store
            .getState()
            .fetchPendingRequests?.(backendId)
            .catch(() => {});
    });

    // Clean up status when session exits
    const _unsubSessionExited = onEvent(MSG.SESSION_EXITED, (payload, backendId) => {
        if (!payload || typeof payload !== "object" || !("sessionId" in payload)) return;
        const { sessionId } = payload as SessionExitedEvent;
        exitedSessions.add(sessionId);
        forgetSession(sessionId);
        // A closed SDK session's transcript and draft are not coming back.
        useSdkSessionStore.getState().forgetSession(backendId, sessionId);
        useMarkdownInputStore.getState().cleanup(sessionId);
        const state = store.getState();
        const { [sessionId]: _, ...remaining } = state.sessionStatus;
        const next: Parameters<SessionStoreApi["setState"]>[0] = { sessionStatus: remaining };
        if (state.pendingRequestsBySession && sessionId in state.pendingRequestsBySession) {
            const { [sessionId]: _pending, ...remainingPending } = state.pendingRequestsBySession;
            next.pendingRequestsBySession = remainingPending;
        }
        if (state.sdkOutcomes && sessionId in state.sdkOutcomes) {
            const { [sessionId]: _outcome, ...remainingOutcomes } = state.sdkOutcomes;
            next.sdkOutcomes = remainingOutcomes;
        }
        store.setState(next);
    });

    const _unsubBrowserTabs = useBrowserTabStore.subscribe((state, previous) => {
        for (const backendId of new Set([
            ...Object.keys(previous.byBackend),
            ...Object.keys(state.byBackend),
        ])) {
            const current = state.byBackend[backendId];
            const old = previous.byBackend[backendId];
            if (current === old) continue;
            store.setState((session) =>
                syncBrowserTabs(session, {
                    tabs: current?.tabs ?? [],
                    knownIds: new Set(old?.tabs.map((tab) => tab.id)),
                    initial: state.initialByBackend[backendId] ?? !old,
                    workspaceKeyFor: (scope) => tabScopeWorkspaceKey(backendId, scope),
                }),
            );
        }
    });
    // A list that landed before its backend became primary skipped the master tabs.
    const _unsubPrimaryBrowserTabs = onPrimaryChange((primary) => {
        const list = primary ? useBrowserTabStore.getState().byBackend[primary] : undefined;
        if (!primary || !list) return;
        store.setState((session) =>
            syncBrowserTabs(session, {
                tabs: list.tabs,
                knownIds: new Set(list.tabs.map((tab) => tab.id)),
                initial: true,
                workspaceKeyFor: (scope) => tabScopeWorkspaceKey(primary, scope),
            }),
        );
    });
    const _unsubSimTabs = useSimTabStore.subscribe((state, previous) => {
        const rekey =
            state.lastRekey && state.lastRekey.seq !== previous.lastRekey?.seq
                ? state.lastRekey
                : null;
        for (const backendId of new Set([
            ...Object.keys(previous.byBackend),
            ...Object.keys(state.byBackend),
        ])) {
            // Identity migration already retagged workspace tabs before rekeyBackend ran;
            // skip removing the vanished provisional backendId slice.
            if (rekey && backendId === rekey.fromId) continue;
            const current = state.byBackend[backendId];
            const old = previous.byBackend[backendId];
            if (current === old) continue;
            store.setState((session) =>
                syncSimTabs(session, {
                    tabs: current?.tabs ?? [],
                    knownIds: new Set(old?.tabs.map((tab) => tab.id)),
                    initial: state.initialByBackend[backendId] ?? !old,
                    workspaceKeyFor: (scope) => tabScopeWorkspaceKey(backendId, scope),
                    backendId,
                }),
            );
        }
    });
    const _unsubPrimarySimTabs = onPrimaryChange((primary) => {
        store.setState((session) => {
            let next = dropForeignMasterSimTabs(session, primary);
            const list = primary ? useSimTabStore.getState().byBackend[primary] : undefined;
            if (primary && list) {
                next = syncSimTabs(next, {
                    tabs: list.tabs,
                    knownIds: new Set(list.tabs.map((tab) => tab.id)),
                    initial: true,
                    workspaceKeyFor: (scope) => tabScopeWorkspaceKey(primary, scope),
                    backendId: primary,
                });
            }
            return next;
        });
    });
    registerBackendRekey("sim-tabs", (fromId, toId) => {
        store.setState((session) => rekeySimTabs(session, fromId, toId));
        useSimTabStore.getState().rekeyBackend(fromId, toId);
    });
    // The "master" workspace key is a singleton and belongs to primary alone.
    const _unsubMasterSessions = onEvent(MSG.MASTER_SESSIONS_LIST, (payload, backendId) => {
        if (backendId !== getPrimary()) return;
        if (!payload || typeof payload !== "object" || !("sessions" in payload)) return;
        const { sessions } = payload as MasterSessionsListResponse;
        store.getState().syncWithMasterSessions(backendId, sessions);
    });

    const _unsubActiveTask = useTaskStore.subscribe((state, prevState) => {
        if (state.activeTaskId === prevState.activeTaskId) {
            return;
        }

        // Task activated → switch to its input or attention tab, which clears CLI attention.
        if (state.activeTaskId) {
            switchToStatusTab(store.getState(), getTaskWorkspaceKey(state.activeTaskId));
            return;
        }

        // Task deactivated (back to project view) → the same for the project's tabs.
        const activeProjectId = useUIStore.getState().activeProjectId;
        if (activeProjectId) {
            switchToStatusTab(store.getState(), getProjectWorkspaceKey(activeProjectId));
        }
    });

    const _unsubActiveProject = useUIStore.subscribe((state, prevState) => {
        if (state.activeProjectId === prevState.activeProjectId || !state.activeProjectId) {
            return;
        }
        // Selecting a task also updates activeProjectId; only switch the project's
        // status tab when the user is actually viewing the project workspace.
        if (useTaskStore.getState().activeTaskId !== null) {
            return;
        }

        switchToStatusTab(store.getState(), getProjectWorkspaceKey(state.activeProjectId));
    });

    const _unsubTrayState = store.subscribe((state, prevState) => {
        if (state.sessionStatus === prevState.sessionStatus) return;
        syncTrayState(state, store);
    });

    syncTrayState(store.getState(), store);

    const _unsubSdkVisits = initSdkSessionVisits(store);

    // --- Window focus tracking ---

    if (window.taskflow?.onWindowFocusChanged) {
        window.taskflow.onWindowFocusChanged((focused: boolean) =>
            onWindowFocusChanged(focused, store),
        );
    } else {
        // Fallback for non-Electron (browser dev mode)
        document.addEventListener("visibilitychange", () => {
            onWindowFocusChanged(document.visibilityState === "visible", store);
        });
    }

    // --- HMR dispose ---

    if (import.meta.hot) {
        import.meta.hot.dispose(() => {
            _unsubTerminalOutput();
            _unsubSessionStatus();
            _unsubPendingRequests();
            _unsubBackendReady();
            _unsubSessionExited();
            _unsubBrowserTabs();
            _unsubPrimaryBrowserTabs();
            _unsubMasterSessions();
            _unsubActiveTask();
            _unsubActiveProject();
            _unsubTrayState();
            _unsubSdkVisits();
        });
    }
}

export { initSessionSubscriptions };
