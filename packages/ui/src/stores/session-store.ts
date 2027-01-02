import { create } from "zustand";
import { arrayMove } from "@dnd-kit/sortable";
import type {
    AgentLaunchOptions,
    DisplaySessionStatus,
    SdkPendingRequestsListResponse,
    SessionMode,
    SessionRef,
    Task,
    SessionStatus,
    SessionCreateResponse,
    SessionResumeResponse,
    TerminalGrid,
    UnseenOutcome,
} from "@taskflow/shared";
import { aggregateDisplayStatus, displaySessionStatus, isAgentType, MSG } from "@taskflow/shared";
import { useSdkSessionStore } from "@taskflow/session-ui";
import {
    BackendDetachedError,
    getPrimary,
    sendFireAndForget,
    sendRequest,
} from "@/lib/connection-registry";
import { evictKeepingDrafts } from "@/lib/draft-eviction";
import { useTaskStore } from "./task-store";
import { useProjectStore } from "./project-store";
import {
    getProjectWorkspaceKey,
    getTaskWorkspaceKey,
    workspaceBackendId,
} from "@/hooks/useActiveWorkspace";
import {
    baseWorkspaceKey,
    normalizeSessionLabel,
    createSessionTab,
    isKnownSessionType,
    exitedSessions,
    isSessionExited,
    pushHistory,
    stepHistory,
    withoutClosing,
    frontTab,
} from "./session-helpers";
import { removedCliSessions, syncOwnerTabs, syncPaneTabs } from "./session-sync";
import type { PendingRequests, Tab } from "./session-helpers";
import {
    clearActivityTimer,
    forgetSession,
    markInteraction,
    noteSessionBackend,
    sdkStatusSessionsOf,
    sessionBackendOf,
    sessionsOwnedBy,
} from "./session-activity";
import { initSessionSubscriptions } from "./session-subscriptions";
import { restoringChats } from "./restoring-chats";
import { noteRunningClose } from "./running-closes";
import { registerBackendReset } from "./store-reset";

/**
 * Owner IDs with an in-flight createSession call that targets a non-default
 * workspace key (e.g. a split right pane). While a create is pending,
 * syncWithTasks/syncWithProjects must not auto-place new sessions for that
 * owner — the createSession caller will place the tab explicitly.
 */
const pendingSessionCreates = new Set<string>();
const pendingSessionCreateCounts = new Map<string, number>();

function incrementPendingSessionCreate(key: string): void {
    const next = (pendingSessionCreateCounts.get(key) ?? 0) + 1;
    pendingSessionCreateCounts.set(key, next);
    pendingSessionCreates.add(key);
}

function decrementPendingSessionCreate(key: string): boolean {
    const current = pendingSessionCreateCounts.get(key) ?? 0;
    if (current <= 0) return false;
    if (current === 1) {
        pendingSessionCreateCounts.delete(key);
        pendingSessionCreates.delete(key);
    } else {
        pendingSessionCreateCounts.set(key, current - 1);
    }
    return true;
}

/** The task and project workspace keys each machine's last sync covered. */
const workspaceKeysByBackend = new Map<string, Set<string>>();
/** The machine whose master sessions the "master" workspace shows. */
let masterBackendId: string | null = null;
/** Monotonic counter per backend to ignore stale SDK pending-request list responses. */
const pendingRequestsEpoch = new Map<string, number>();
/** SDK session IDs whose status was last reported for each backend via SDK_PENDING_REQUESTS_LIST. */
const sdkStatusSessionsByBackend = new Map<string, Set<string>>();

function bumpPendingRequestsEpoch(backendId: string): number {
    const next = (pendingRequestsEpoch.get(backendId) ?? 0) + 1;
    pendingRequestsEpoch.set(backendId, next);
    return next;
}

/**
 * The keys a sync for one machine may rebuild: the ones its previous list held,
 * so a record that vanished from it takes its tabs along, plus the current ones.
 * Records the current keys as what the next sync starts from.
 */
function claimWorkspaceKeys(backendId: string, keyPrefix: string, keys: string[]): Set<string> {
    const held = workspaceKeysByBackend.get(backendId) ?? new Set<string>();
    const owned = new Set([...held, ...keys]);
    const next = new Set([...held].filter((key) => !key.startsWith(keyPrefix)));
    for (const key of keys) next.add(key);
    workspaceKeysByBackend.set(backendId, next);
    return owned;
}

/**
 * A session change touches the records of the machine it ran on. A failed
 * refetch leaves the previous records in place, as before. The master
 * workspace is primary's alone, whichever machine the change ran on.
 */
function refetchRecords(
    backendId: string,
    which: { tasks: boolean; projects: boolean; master?: boolean },
): Promise<unknown> {
    const primary = which.master ? getPrimary() : null;
    return Promise.all([
        primary
            ? sendRequest<{ sessions: SessionRef[] }>(primary, MSG.MASTER_SESSIONS_LIST)
                  .then(({ sessions }) =>
                      useSessionStore.getState().syncWithMasterSessions(primary, sessions),
                  )
                  .catch(() => {})
            : null,
        which.tasks
            ? useTaskStore
                  .getState()
                  .fetchTasks(backendId)
                  .catch(() => {})
            : null,
        which.projects
            ? useProjectStore
                  .getState()
                  .fetchProjects(backendId)
                  .catch(() => {})
            : null,
    ]);
}

/**
 * The machine a session runs on: the one it was created on or last reported
 * from, else the machine of the workspace whose tab holds it.
 */
export function sessionBackend(sessionId: string): string | null {
    const noted = sessionBackendOf(sessionId);
    if (noted) return noted;
    for (const [workspaceKey, tabs] of Object.entries(useSessionStore.getState().tabsByWorkspace)) {
        if (tabs.some((tab) => tab.sessionId === sessionId))
            return workspaceBackendId(workspaceKey);
    }
    return null;
}

/** Closes that still run, so that a second one of the same session joins the first. */
const closingSessions = new Map<string, Promise<void>>();

/** Renames without an answer yet, with the last name the machine is known to have. */
const runningRenames = new Map<string, { savedLabel: string; count: number }>();

/** Whether a task or project lists the session, by the records held here. */
function isRecorded(sessionId: string): boolean {
    const owners = [...useTaskStore.getState().tasks, ...useProjectStore.getState().projects];
    return owners.some((owner) => owner.sessions.some((session) => session.id === sessionId));
}

interface SessionStore {
    tabsByWorkspace: Record<string, Tab[]>;
    activeTabByWorkspace: Record<string, string>;
    /** Tabs being closed, by id: still in `tabsByWorkspace`, but not shown. */
    closingTabs: Record<string, true>;
    sessionStatus: Partial<Record<string, SessionStatus>>;
    pendingRequestsBySession: Record<string, PendingRequests>;
    /** SDK session ID → its outcome (finished turn or error) nobody has viewed yet. */
    sdkOutcomes: Record<string, UnseenOutcome>;
    lastTerminalSize: TerminalGrid | null;
    /**
     * `owner.backendId` names the owner's machine; without it the machine is
     * looked up from the owner's record (master: primary).
     */
    createSession(
        owner: { taskId?: string; projectId?: string; master?: boolean; backendId?: string },
        type: Tab["type"],
        label?: string,
        prompt?: string,
        shell?: string,
        agentOptions?: AgentLaunchOptions,
        editorOpts?: { editorId: string; filePath: string; line?: number },
        cwd?: string,
        targetWorkspaceKey?: string,
        mode?: SessionMode,
        /** Run as CLI when the options rule SDK out, instead of failing. */
        cliFallback?: true,
    ): Promise<string>;
    closeSession(sessionId: string): Promise<void>;
    resumeSession(sessionId: string, cols?: number, rows?: number): Promise<void>;
    /** False when the session's machine could not be reached, so nothing was sent. */
    sendInput(sessionId: string, data: string, typed?: boolean): boolean;
    /** The size that fits a terminal's pane, which new ones start with. */
    noteTerminalSize(sessionId: string, size: TerminalGrid): void;
    addTab(workspaceKey: string, tab: Tab): void;
    /** Hides the tab at once; it comes back, with a rejection, when its machine refuses. */
    closeTab(workspaceKey: string, tabId: string): Promise<void>;
    setActiveTab(workspaceKey: string, tabId: string): void;
    /**
     * A falsy `status` drops the entry. `outcome`: `null` drops the SDK outcome, `undefined`
     * leaves it as it is, a value sets it.
     */
    setSessionStatus(
        sessionId: string,
        status?: SessionStatus | null,
        outcome?: UnseenOutcome | null,
    ): void;
    /** A count of zero drops the entry. */
    setPendingRequests(sessionId: string, pending: PendingRequests): void;
    fetchPendingRequests(backendId: string): Promise<void>;
    getTaskStatus(taskId: string): DisplaySessionStatus | undefined;
    /** Shows the name at once. Takes it back and rejects when the machine can't save it. */
    renameTab(workspaceKey: string, tabId: string, newLabel: string): Promise<void>;
    setTabMode(workspaceKey: string, tabId: string, mode: "preview" | "edit"): void;
    setTabScrollTop(workspaceKey: string, tabId: string, scrollTop: number): void;
    setTabUrl(workspaceKey: string, tabId: string, url: string): void;
    navigateTab(workspaceKey: string, tabId: string, filePath: string): void;
    stepTabHistory(workspaceKey: string, tabId: string, delta: -1 | 1): void;
    reorderTabs(workspaceKey: string, activeId: string, overId: string): void;
    updateAutoTitle(workspaceKey: string, tabId: string, title: string): void;
    getTabs(workspaceKey: string): Tab[];
    getActiveTab(workspaceKey: string): Tab | undefined;
    mergeSplitTabs(workspaceKey: string): void;
    moveTabToPane(sourceKey: string, targetKey: string, tabId: string, insertIndex?: number): void;
    /** `tasks` is that machine's whole list; other machines' workspaces are left alone. */
    syncWithTasks(backendId: string, tasks: Task[]): void;
    /** `projects` is that machine's whole list; other machines' workspaces are left alone. */
    syncWithProjects(backendId: string, projects: { id: string; sessions: SessionRef[] }[]): void;
    syncWithMasterSessions(backendId: string, sessions: SessionRef[]): void;
}

/**
 * A session that ended while its machine was disconnected sent no exit here: its status
 * goes with its tab, or the tray would show it for good.
 */
function withoutRemovedStatuses(
    state: SessionStore,
    synced: Pick<SessionStore, "tabsByWorkspace" | "activeTabByWorkspace">,
): Partial<SessionStore> {
    const removed = removedCliSessions(state.tabsByWorkspace, synced.tabsByWorkspace);
    for (const sessionId of removed) forgetSession(sessionId);
    if (![...removed].some((sessionId) => sessionId in state.sessionStatus)) return synced;
    return {
        ...synced,
        sessionStatus: Object.fromEntries(
            Object.entries(state.sessionStatus).filter(([sessionId]) => !removed.has(sessionId)),
        ),
    };
}

export type { Tab };
export { isSessionExited };

export const useSessionStore = create<SessionStore>((set, get) => ({
    tabsByWorkspace: {},
    activeTabByWorkspace: {},
    closingTabs: {},
    sessionStatus: {},
    pendingRequestsBySession: {},
    sdkOutcomes: {},
    lastTerminalSize: null,
    async createSession(
        owner,
        type,
        label,
        prompt,
        shell,
        agentOptions,
        editorOpts,
        cwd,
        targetWorkspaceKey,
        mode,
        cliFallback,
    ) {
        const { backendId: ownerBackendId, ...ownerIds } = owner;
        const ownerId = owner.taskId ?? owner.projectId;
        if (!ownerId && !owner.master)
            throw new Error("Either taskId, projectId, or master is required");

        const ownerWorkspaceKey = owner.taskId
            ? getTaskWorkspaceKey(owner.taskId)
            : ownerId
              ? getProjectWorkspaceKey(ownerId)
              : "master";
        // The session runs where its owner lives; asking any other machine
        // could start it in a checkout that merely shares the path.
        const backendId = ownerBackendId || workspaceBackendId(ownerWorkspaceKey);
        if (!backendId) throw new Error("No attached machine holds this session's owner");

        // When targeting a non-default workspace key (e.g. split right pane),
        // block syncWithTasks from auto-placing the session while we await.
        const pendingKey = ownerId ?? (owner.master ? "master" : undefined);
        const records = {
            tasks: !!owner.taskId,
            projects: !!owner.projectId,
            master: !!owner.master,
        };
        let incrementedPending = false;
        if (targetWorkspaceKey && pendingKey) {
            incrementPendingSessionCreate(pendingKey);
            incrementedPending = true;
        }

        const lastTerminalSize = get().lastTerminalSize;
        let sessionId: string;
        let createdMode: SessionMode | undefined;
        try {
            ({ sessionId, mode: createdMode } = await sendRequest<SessionCreateResponse>(
                backendId,
                MSG.SESSION_CREATE,
                {
                    ...ownerIds,
                    type,
                    ...(mode && { mode }),
                    ...(cliFallback && { cliFallback }),
                    label,
                    prompt,
                    shell,
                    cwd,
                    cols: lastTerminalSize?.cols,
                    rows: lastTerminalSize?.rows,
                    agentOptions,
                    ...(editorOpts && {
                        editorId: editorOpts.editorId,
                        filePath: editorOpts.filePath,
                        line: editorOpts.line,
                    }),
                },
            ));
            if (incrementedPending && pendingKey) {
                decrementPendingSessionCreate(pendingKey);
                incrementedPending = false;
            }
        } catch (error) {
            // A failed create must not keep syncs from placing the owner's sessions,
            // and has to bring those that came meanwhile.
            if (incrementedPending && pendingKey && decrementPendingSessionCreate(pendingKey)) {
                void refetchRecords(backendId, records);
            }
            throw error;
        }
        const effectiveMode = createdMode ?? mode;
        const tab: Tab = {
            id: sessionId,
            type,
            label: normalizeSessionLabel(type, label),
            sessionId,
            // The machine's own time comes with the records fetched below.
            createdAt: new Date().toISOString(),
            ...(effectiveMode && { sessionMode: effectiveMode }),
            ...(type === "shell" && { autoTitle: true }),
            ...(isAgentType(type) && { movable: true }),
            ...(editorOpts && { filePath: editorOpts.filePath }),
        };
        noteSessionBackend(sessionId, backendId);
        get().addTab(targetWorkspaceKey ?? ownerWorkspaceKey, tab);
        // A create aimed at a pane holds off the broadcast that carries the
        // session's cwd, so the owner's records are fetched again for it.
        await refetchRecords(backendId, records);
        useProjectStore.getState().followOutOfArchive(owner);
        return sessionId;
    },
    async closeSession(sessionId) {
        const backendId = sessionBackend(sessionId);
        if (!backendId) throw new Error(`No attached machine runs session ${sessionId}`);
        await sendRequest(backendId, MSG.SESSION_CLOSE, { sessionId });
        await refetchRecords(backendId, { tasks: true, projects: true });
    },
    async resumeSession(sessionId, cols, rows) {
        const backendId = sessionBackend(sessionId);
        if (!backendId) throw new Error(`No attached machine runs session ${sessionId}`);
        set((state) => ({
            tabsByWorkspace: Object.fromEntries(
                Object.entries(state.tabsByWorkspace).map(([key, tabs]) => [
                    key,
                    tabs.map((tab) =>
                        tab.sessionId === sessionId
                            ? { ...tab, sessionState: "resuming" as const }
                            : tab,
                    ),
                ]),
            ),
        }));
        try {
            await sendRequest<SessionResumeResponse>(backendId, MSG.SESSION_RESUME, {
                sessionId,
                cols,
                rows,
            });
        } finally {
            await refetchRecords(backendId, { tasks: true, projects: true, master: true });
        }
    },
    sendInput(sessionId, data, typed) {
        markInteraction(sessionId);
        const backendId = sessionBackend(sessionId);
        if (!backendId) return false;
        return sendFireAndForget(backendId, MSG.SESSION_INPUT, {
            sessionId,
            data,
            ...(typed && { typed }),
        });
    },
    noteTerminalSize(sessionId, size) {
        markInteraction(sessionId);
        set({ lastTerminalSize: size });
    },
    addTab(workspaceKey, tab) {
        set((s) => {
            const existing = s.tabsByWorkspace[workspaceKey] ?? [];
            // Prevent duplicate tabs for the same session (race between
            // MSG.TASK_UPDATED broadcast triggering syncWithTasks and the
            // SESSION_CREATE response calling addTab directly).
            const existingTab = tab.sessionId
                ? existing.find((t) => t.sessionId === tab.sessionId)
                : undefined;
            if (existingTab) {
                return {
                    activeTabByWorkspace: {
                        ...s.activeTabByWorkspace,
                        [workspaceKey]: existingTab.id,
                    },
                };
            }

            const nextTabs = {
                ...s.tabsByWorkspace,
                [workspaceKey]: [...existing, tab],
            };

            // If the session was placed in a split pane (:right key) but a
            // broadcast-driven sync already added it to the sibling pane (or
            // vice-versa), remove the duplicate from the sibling and keep the
            // sibling's active tab valid.
            const nextActive = { ...s.activeTabByWorkspace, [workspaceKey]: tab.id };
            if (tab.sessionId) {
                const siblingKey = workspaceKey.endsWith(":right")
                    ? workspaceKey.slice(0, -":right".length)
                    : `${workspaceKey}:right`;
                const siblingTabs = nextTabs[siblingKey];
                const removed = siblingTabs?.find((t) => t.sessionId === tab.sessionId);
                if (siblingTabs && removed) {
                    const remaining = siblingTabs.filter((t) => t.sessionId !== tab.sessionId);
                    nextTabs[siblingKey] = remaining;
                    if (s.activeTabByWorkspace[siblingKey] === removed.id) {
                        const fallback = withoutClosing(remaining, s.closingTabs).at(-1);
                        nextActive[siblingKey] = fallback?.id ?? "";
                    }
                }
            }

            return {
                tabsByWorkspace: nextTabs,
                activeTabByWorkspace: nextActive,
            };
        });
    },
    closeTab(workspaceKey, tabId) {
        const tab = (get().tabsByWorkspace[workspaceKey] ?? []).find((entry) => entry.id === tabId);
        const running = tab?.sessionId ? closingSessions.get(tab.sessionId) : undefined;
        if (running) return running;
        const hide = () =>
            set((s) => {
                const isActive = s.activeTabByWorkspace[workspaceKey] === tabId;
                const closingTabs = { ...s.closingTabs, [tabId]: true as const };
                const next = withoutClosing(s.tabsByWorkspace[workspaceKey] ?? [], closingTabs).at(
                    -1,
                );
                return {
                    closingTabs,
                    activeTabByWorkspace: isActive
                        ? { ...s.activeTabByWorkspace, [workspaceKey]: next?.id ?? "" }
                        : s.activeTabByWorkspace,
                };
            });
        /** Shows the tab again, if there still is one: refused, or a restored chat's. */
        const unhide = () => {
            if (!get().closingTabs[tabId]) return;
            set((s) => {
                const { [tabId]: _, ...closingTabs } = s.closingTabs;
                const tabs = s.tabsByWorkspace[workspaceKey] ?? [];
                const isBack = tabs.some(({ id }) => id === tabId);
                return {
                    closingTabs,
                    activeTabByWorkspace:
                        isBack && !s.activeTabByWorkspace[workspaceKey]
                            ? { ...s.activeTabByWorkspace, [workspaceKey]: tabId }
                            : s.activeTabByWorkspace,
                };
            });
        };
        const close = async (): Promise<void> => {
            if (tab?.browserTabId) {
                const backendId = workspaceBackendId(workspaceKey);
                if (!backendId) throw new Error("Browser tab backend is not attached");
                await sendRequest(backendId, MSG.BROWSER_TAB_CLOSE, { id: tab.browserTabId });
                return;
            }
            if (tab?.simTabId) {
                const backendId = tab.simBackendId ?? workspaceBackendId(workspaceKey);
                if (!backendId) throw new Error("Simulator tab backend is not attached");
                await sendRequest(backendId, MSG.SIM_TAB_CLOSE, { id: tab.simTabId });
                return;
            }
            if (tab?.sessionId) {
                try {
                    await get().closeSession(tab.sessionId);
                } catch (error) {
                    // A tab whose machine is gone is stale and goes. One whose
                    // machine is attached but did not take the close stays: its
                    // process may live on, and the next sync settles it.
                    const detached =
                        error instanceof BackendDetachedError || !sessionBackend(tab.sessionId);
                    if (!detached) throw error;
                }
                exitedSessions.delete(tab.sessionId);
                // The records took the tab, and brought another for a chat restored since.
                if (isGone && findSessionTab(tab.sessionId)) return;
            }
            set((s) => {
                const tabs = (s.tabsByWorkspace[workspaceKey] ?? []).filter((t) => t.id !== tabId);
                const activeId =
                    s.activeTabByWorkspace[workspaceKey] === tabId
                        ? (tabs[tabs.length - 1]?.id ?? "")
                        : s.activeTabByWorkspace[workspaceKey];
                const { [tab?.sessionId ?? ""]: _, ...remainingStatus } = s.sessionStatus;
                const { [tab?.sessionId ?? ""]: _pending, ...remainingPending } =
                    s.pendingRequestsBySession;
                const { [tab?.sessionId ?? ""]: _outcome, ...remainingOutcomes } = s.sdkOutcomes;
                return {
                    tabsByWorkspace: { ...s.tabsByWorkspace, [workspaceKey]: tabs },
                    activeTabByWorkspace: { ...s.activeTabByWorkspace, [workspaceKey]: activeId },
                    sessionStatus: tab?.sessionId ? remainingStatus : s.sessionStatus,
                    pendingRequestsBySession: tab?.sessionId
                        ? remainingPending
                        : s.pendingRequestsBySession,
                    sdkOutcomes: tab?.sessionId ? remainingOutcomes : s.sdkOutcomes,
                };
            });
        };
        // Looked up now: nothing may know it once the session is gone.
        const backendId = tab?.sessionId ? sessionBackend(tab.sessionId) : null;
        let isGone = false;
        const stopWatching: () => void = useSessionStore.subscribe(() => {
            if (!tab?.sessionId || findSessionTab(tab.sessionId)) return;
            isGone = true;
            unhide();
            // A tab with this id from now on is a restored chat's, closed by itself.
            forget(tab.sessionId);
        });
        const forget = (sessionId: string) => {
            if (closingSessions.get(sessionId) === closing) closingSessions.delete(sessionId);
        };
        if (tab) hide();
        const closing: Promise<void> = close()
            .finally(() => {
                stopWatching();
                unhide();
            })
            .then(() => {
                if (!backendId || !tab?.sessionId || !isRecorded(tab.sessionId)) return;
                // Another client restored the chat meanwhile: it gets a new tab. This one had to
                // go, because its terminal can't follow the new process.
                void refetchRecords(backendId, { tasks: true, projects: true });
            });
        if (tab?.sessionId) {
            const { sessionId } = tab;
            closingSessions.set(sessionId, closing);
            const settle = () => forget(sessionId);
            closing.then(settle, settle);
            noteRunningClose(workspaceKey, sessionId, closing);
        }
        return closing;
    },
    setActiveTab(workspaceKey, tabId) {
        // It isn't shown, so the pane would be blank.
        if (get().closingTabs[tabId]) return;
        set((s) => {
            const next = {
                activeTabByWorkspace: { ...s.activeTabByWorkspace, [workspaceKey]: tabId },
            };
            const newTab = (s.tabsByWorkspace[workspaceKey] ?? []).find((tab) => tab.id === tabId);
            const sessionIdToClear =
                newTab?.sessionId &&
                newTab.sessionMode !== "sdk" &&
                s.sessionStatus[newTab.sessionId] === "attention"
                    ? newTab.sessionId
                    : undefined;

            if (sessionIdToClear) {
                const { [sessionIdToClear]: _, ...nextStatus } = s.sessionStatus;
                return { ...next, sessionStatus: nextStatus };
            }

            return next;
        });
    },
    setSessionStatus(sessionId, status, outcome) {
        set((s) => {
            let sessionStatus = s.sessionStatus;
            if (!status) {
                if (sessionId in sessionStatus) {
                    const { [sessionId]: _, ...nextStatus } = sessionStatus;
                    sessionStatus = nextStatus;
                }
            } else if (sessionStatus[sessionId] !== status) {
                sessionStatus = { ...sessionStatus, [sessionId]: status };
            }

            let sdkOutcomes = s.sdkOutcomes;
            if (outcome === null) {
                if (sessionId in sdkOutcomes) {
                    const { [sessionId]: _, ...nextOutcomes } = sdkOutcomes;
                    sdkOutcomes = nextOutcomes;
                }
            } else if (outcome !== undefined) {
                const existing = sdkOutcomes[sessionId];
                if (existing?.id !== outcome.id || existing.at !== outcome.at) {
                    sdkOutcomes = { ...sdkOutcomes, [sessionId]: outcome };
                }
            }

            if (sessionStatus === s.sessionStatus && sdkOutcomes === s.sdkOutcomes) return s;
            return { sessionStatus, sdkOutcomes };
        });
    },
    setPendingRequests(sessionId, pending) {
        set((s) => {
            const existing = s.pendingRequestsBySession[sessionId];
            if (pending.count <= 0) {
                if (!existing) return s;
                const { [sessionId]: _, ...rest } = s.pendingRequestsBySession;
                return { pendingRequestsBySession: rest };
            }
            if (
                existing &&
                existing.backendId === pending.backendId &&
                existing.count === pending.count &&
                existing.kind === pending.kind &&
                existing.since === pending.since &&
                existing.approval?.requestId === pending.approval?.requestId
            ) {
                return s;
            }
            return {
                pendingRequestsBySession: {
                    ...s.pendingRequestsBySession,
                    [sessionId]: pending,
                },
            };
        });
    },
    async fetchPendingRequests(backendId) {
        const epoch = bumpPendingRequestsEpoch(backendId);
        const response = await sendRequest<SdkPendingRequestsListResponse>(
            backendId,
            MSG.SDK_PENDING_REQUESTS_LIST,
            {},
        );
        if (pendingRequestsEpoch.get(backendId) !== epoch) return;
        const counts = response?.counts ?? {};
        const statuses = response?.statuses;
        const outcomes = response?.outcomes ?? {};
        set((s) => {
            const nextPending: Record<string, PendingRequests> = {};
            for (const [sessionId, entry] of Object.entries(s.pendingRequestsBySession)) {
                if (entry.backendId !== backendId) {
                    nextPending[sessionId] = entry;
                }
            }
            for (const [sessionId, count] of Object.entries(counts)) {
                if (typeof count === "number" && count > 0) {
                    noteSessionBackend(sessionId, backendId);
                    nextPending[sessionId] = {
                        backendId,
                        count,
                        kind: response.kinds?.[sessionId] ?? null,
                        since: response.since?.[sessionId] ?? null,
                        approval: response.approvals?.[sessionId],
                    };
                }
            }

            if (!statuses) {
                return { pendingRequestsBySession: nextPending };
            }

            const ownedKeys = new Set(workspaceKeysByBackend.get(backendId) ?? []);
            if (masterBackendId === backendId) ownedKeys.add("master");
            const prevTracked = sdkStatusSessionsByBackend.get(backendId) ?? new Set<string>();
            const backendSdkIds = new Set<string>(prevTracked);
            // A session known only from a live event (no tab, not in the last list) is this
            // machine's too when it reported an SDK status or an outcome from here.
            for (const sessionId of sdkStatusSessionsOf(backendId)) backendSdkIds.add(sessionId);
            for (const sessionId of Object.keys(s.sdkOutcomes)) {
                if (sessionBackendOf(sessionId) === backendId) backendSdkIds.add(sessionId);
            }
            for (const [key, tabs] of Object.entries(s.tabsByWorkspace)) {
                if (!ownedKeys.has(baseWorkspaceKey(key))) continue;
                for (const tab of tabs) {
                    if (tab.sessionMode === "sdk" && tab.sessionId) {
                        backendSdkIds.add(tab.sessionId);
                    }
                }
            }

            const staleIds = new Set<string>();
            for (const sessionId of backendSdkIds) {
                if (!(sessionId in statuses)) {
                    clearActivityTimer(sessionId);
                    staleIds.add(sessionId);
                }
            }
            const nextStatus: Partial<Record<string, SessionStatus>> = Object.fromEntries(
                Object.entries(s.sessionStatus).filter(([id]) => !staleIds.has(id)),
            );
            const nextTracked = new Set<string>();
            for (const [sessionId, status] of Object.entries(statuses)) {
                if (!status) continue;
                noteSessionBackend(sessionId, backendId);
                clearActivityTimer(sessionId);
                nextStatus[sessionId] = status;
                nextTracked.add(sessionId);
            }
            sdkStatusSessionsByBackend.set(backendId, nextTracked);

            // This machine's SDK outcomes are replaced by the list's.
            const nextOutcomes: Record<string, UnseenOutcome> = Object.fromEntries(
                Object.entries(s.sdkOutcomes).filter(([id]) => !backendSdkIds.has(id)),
            );
            for (const [sessionId, outcome] of Object.entries(outcomes)) {
                if (typeof outcome !== "string") continue;
                nextOutcomes[sessionId] = {
                    id: outcome,
                    at: response.outcomeTimes?.[sessionId] ?? null,
                };
            }

            return {
                pendingRequestsBySession: nextPending,
                sessionStatus: nextStatus,
                sdkOutcomes: nextOutcomes,
            };
        });
    },
    getTaskStatus(taskId) {
        const { tabsByWorkspace, sessionStatus, pendingRequestsBySession } = get();
        const workspaceKey = getTaskWorkspaceKey(taskId);
        const tabs = [
            ...(tabsByWorkspace[workspaceKey] ?? []),
            ...(tabsByWorkspace[`${workspaceKey}:right`] ?? []),
        ];
        return aggregateDisplayStatus(
            tabs.map((tab) =>
                tab.sessionId
                    ? displaySessionStatus(
                          sessionStatus[tab.sessionId],
                          tab.sessionMode,
                          pendingRequestsBySession[tab.sessionId]?.count ?? 0,
                      )
                    : undefined,
            ),
        );
    },
    setTabMode(workspaceKey, tabId, mode) {
        set((s) => {
            const tabs = s.tabsByWorkspace[workspaceKey];
            if (!tabs) return s;
            let changed = false;
            const next = tabs.map((tab) => {
                if (tab.id !== tabId || (tab.mode ?? "preview") === mode) return tab;
                changed = true;
                return { ...tab, mode };
            });
            if (!changed) return s;
            return { tabsByWorkspace: { ...s.tabsByWorkspace, [workspaceKey]: next } };
        });
    },
    setTabScrollTop(workspaceKey, tabId, scrollTop) {
        set((s) => {
            const tabs = s.tabsByWorkspace[workspaceKey];
            if (!tabs) return s;
            let changed = false;
            const next = tabs.map((tab) => {
                if (tab.id !== tabId || tab.previewScrollTop === scrollTop) return tab;
                changed = true;
                return { ...tab, previewScrollTop: scrollTop };
            });
            if (!changed) return s;
            return { tabsByWorkspace: { ...s.tabsByWorkspace, [workspaceKey]: next } };
        });
    },
    setTabUrl(workspaceKey, tabId, url) {
        set((s) => {
            const tabs = s.tabsByWorkspace[workspaceKey];
            if (!tabs) return s;
            let changed = false;
            const next = tabs.map((tab) => {
                if (tab.id !== tabId || tab.url === url) return tab;
                changed = true;
                return { ...tab, url };
            });
            if (!changed) return s;
            return { tabsByWorkspace: { ...s.tabsByWorkspace, [workspaceKey]: next } };
        });
    },
    navigateTab(workspaceKey, tabId, filePath) {
        set((s) => {
            const tabs = s.tabsByWorkspace[workspaceKey];
            if (!tabs) return s;
            let changed = false;
            const next = tabs.map((tab) => {
                if (tab.id !== tabId) return tab;
                const updated = pushHistory(tab, filePath);
                if (updated !== tab) changed = true;
                return updated;
            });
            if (!changed) return s;
            return { tabsByWorkspace: { ...s.tabsByWorkspace, [workspaceKey]: next } };
        });
    },
    stepTabHistory(workspaceKey, tabId, delta) {
        set((s) => {
            const tabs = s.tabsByWorkspace[workspaceKey];
            if (!tabs) return s;
            let changed = false;
            const next = tabs.map((tab) => {
                if (tab.id !== tabId) return tab;
                const updated = stepHistory(tab, delta);
                if (updated !== tab) changed = true;
                return updated;
            });
            if (!changed) return s;
            return { tabsByWorkspace: { ...s.tabsByWorkspace, [workspaceKey]: next } };
        });
    },
    async renameTab(workspaceKey, tabId, newLabel) {
        const tabs = get().tabsByWorkspace[workspaceKey] ?? [];
        const tab = tabs.find((t) => t.id === tabId);
        if (!tab) return;

        // Always lock autoTitle on manual rename, even if label is unchanged
        const labelChanged = tab.label !== newLabel;
        const autoTitleChanged = tab.autoTitle !== false;
        // Confirming a chat's default name keeps it: no generated name replaces it.
        const sendsLabel = labelChanged || isAgentType(tab.type);

        if (!sendsLabel && !autoTitleChanged) return;

        set((s) => ({
            tabsByWorkspace: {
                ...s.tabsByWorkspace,
                [workspaceKey]: (s.tabsByWorkspace[workspaceKey] ?? []).map((t) =>
                    t.id === tabId ? { ...t, label: newLabel, autoTitle: false } : t,
                ),
            },
        }));

        const sessionBackendId = tab.sessionId ? sessionBackend(tab.sessionId) : null;
        if (sendsLabel && tab.sessionId && sessionBackendId) {
            const { sessionId } = tab;
            const renames = runningRenames.get(sessionId) ?? { savedLabel: tab.label, count: 0 };
            runningRenames.set(sessionId, renames);
            renames.count++;
            const payload = { sessionId, label: newLabel };
            try {
                await sendRequest(sessionBackendId, MSG.SESSION_RENAME, payload);
                renames.savedLabel = newLabel;
            } catch (error) {
                // It may be in the other pane by now.
                const found = findSessionTab(sessionId);
                if (found?.tab.label === newLabel) {
                    set((s) => ({
                        tabsByWorkspace: {
                            ...s.tabsByWorkspace,
                            [found.workspaceKey]: s.tabsByWorkspace[found.workspaceKey].map((t) =>
                                t.id === found.tab.id ? { ...t, label: renames.savedLabel } : t,
                            ),
                        },
                    }));
                }
                throw error;
            } finally {
                if (--renames.count === 0) runningRenames.delete(sessionId);
            }
        }
    },
    reorderTabs(workspaceKey, activeId, overId) {
        set((s) => {
            const tabs = s.tabsByWorkspace[workspaceKey];
            if (!tabs) return s;
            const oldIndex = tabs.findIndex((t) => t.id === activeId);
            const newIndex = tabs.findIndex((t) => t.id === overId);
            if (oldIndex === -1 || newIndex === -1) return s;
            return {
                tabsByWorkspace: {
                    ...s.tabsByWorkspace,
                    [workspaceKey]: arrayMove(tabs, oldIndex, newIndex),
                },
            };
        });
    },
    updateAutoTitle(workspaceKey, tabId, title) {
        const tabs = get().tabsByWorkspace[workspaceKey] ?? [];
        const tab = tabs.find((t) => t.id === tabId);
        if (!tab || tab.type !== "shell" || tab.autoTitle === false) return;
        if (tab.label === title) return;

        set((s) => ({
            tabsByWorkspace: {
                ...s.tabsByWorkspace,
                [workspaceKey]: (s.tabsByWorkspace[workspaceKey] ?? []).map((t) =>
                    t.id === tabId ? { ...t, label: title, autoTitle: true } : t,
                ),
            },
        }));
    },
    getTabs(workspaceKey) {
        return get().tabsByWorkspace[workspaceKey] ?? [];
    },
    getActiveTab(workspaceKey) {
        const { closingTabs, activeTabByWorkspace } = get();
        const shown = withoutClosing(get().getTabs(workspaceKey), closingTabs);
        return frontTab(shown, closingTabs, activeTabByWorkspace[workspaceKey]);
    },
    mergeSplitTabs(workspaceKey) {
        set((s) => {
            const rightKey = `${workspaceKey}:right`;
            const rightTabs = s.tabsByWorkspace[rightKey] ?? [];

            const { [rightKey]: _rt, ...tabsWithoutRight } = s.tabsByWorkspace;
            const { [rightKey]: _ra, ...activeWithoutRight } = s.activeTabByWorkspace;

            if (rightTabs.length === 0) {
                return {
                    tabsByWorkspace: tabsWithoutRight,
                    activeTabByWorkspace: activeWithoutRight,
                };
            }

            const baseTabs = tabsWithoutRight[workspaceKey] ?? [];
            const mergedTabs = [...baseTabs, ...rightTabs];

            return {
                tabsByWorkspace: {
                    ...tabsWithoutRight,
                    [workspaceKey]: mergedTabs,
                },
                activeTabByWorkspace: activeWithoutRight,
            };
        });
    },
    moveTabToPane(sourceKey, targetKey, tabId, insertIndex) {
        set((s) => {
            const sourceTabs = s.tabsByWorkspace[sourceKey] ?? [];
            const tab = sourceTabs.find((t) => t.id === tabId);
            if (!tab) return s;

            const newSourceTabs = sourceTabs.filter((t) => t.id !== tabId);
            const targetTabs = s.tabsByWorkspace[targetKey] ?? [];
            const newTargetTabs =
                insertIndex !== undefined
                    ? [...targetTabs.slice(0, insertIndex), tab, ...targetTabs.slice(insertIndex)]
                    : [...targetTabs, tab];

            const currentSourceActive = s.activeTabByWorkspace[sourceKey];
            const sourceActiveId =
                currentSourceActive === tabId
                    ? (newSourceTabs[newSourceTabs.length - 1]?.id ?? "")
                    : currentSourceActive;

            return {
                tabsByWorkspace: {
                    ...s.tabsByWorkspace,
                    [sourceKey]: newSourceTabs,
                    [targetKey]: newTargetTabs,
                },
                activeTabByWorkspace: {
                    ...s.activeTabByWorkspace,
                    [sourceKey]: sourceActiveId,
                    [targetKey]: tab.id,
                },
            };
        });
    },
    syncWithTasks(backendId, tasks) {
        const ownedWorkspaceKeys = claimWorkspaceKeys(
            backendId,
            "task:",
            tasks.map((task) => getTaskWorkspaceKey(task.id)),
        );
        set((state) =>
            withoutRemovedStatuses(
                state,
                syncOwnerTabs({
                    owners: tasks,
                    keyPrefix: "task:",
                    getWorkspaceKey: getTaskWorkspaceKey,
                    ownedWorkspaceKeys,
                    pendingSessionCreates,
                    restoringChats,
                    tabsByWorkspace: state.tabsByWorkspace,
                    activeTabByWorkspace: state.activeTabByWorkspace,
                }),
            ),
        );
    },
    syncWithProjects(backendId, projects) {
        const ownedWorkspaceKeys = claimWorkspaceKeys(
            backendId,
            "project:",
            projects.map((project) => getProjectWorkspaceKey(project.id)),
        );
        set((state) =>
            withoutRemovedStatuses(
                state,
                syncOwnerTabs({
                    owners: projects,
                    keyPrefix: "project:",
                    getWorkspaceKey: getProjectWorkspaceKey,
                    ownedWorkspaceKeys,
                    pendingSessionCreates,
                    restoringChats,
                    tabsByWorkspace: state.tabsByWorkspace,
                    activeTabByWorkspace: state.activeTabByWorkspace,
                }),
            ),
        );
    },
    syncWithMasterSessions(backendId, sessions) {
        masterBackendId = backendId;
        set((state) => {
            const workspaceKey = "master";
            const rightKey = "master:right";
            const sessionsById = new Map(sessions.map((s) => [s.id, s]));

            // Right-pane tabs: filter by session existence only, no new sessions added.
            // The base list is copied because new sessions are pushed onto it below.
            const rightTabs = syncPaneTabs(state.tabsByWorkspace[rightKey] ?? [], sessionsById);
            const tabs = [...syncPaneTabs(state.tabsByWorkspace[workspaceKey] ?? [], sessionsById)];

            if (!pendingSessionCreates.has("master")) {
                for (const session of sessions) {
                    if (!isKnownSessionType(session)) continue;
                    const alreadyInBase = tabs.some((tab) => tab.sessionId === session.id);
                    const alreadyInRight = rightTabs.some((tab) => tab.sessionId === session.id);
                    if (!alreadyInBase && !alreadyInRight) {
                        tabs.push(createSessionTab(session));
                    }
                }
            }

            // Build result by removing stale keys and adding current ones
            const { [workspaceKey]: _wt, [rightKey]: _rt, ...restTabs } = state.tabsByWorkspace;
            const {
                [workspaceKey]: _wa,
                [rightKey]: _ra,
                ...restActive
            } = state.activeTabByWorkspace;

            const nextTabsByWorkspace: Record<string, Tab[]> = { ...restTabs };
            const nextActiveTabByWorkspace: Record<string, string> = { ...restActive };

            if (rightTabs.length > 0) {
                nextTabsByWorkspace[rightKey] = rightTabs;
                const currentRightActiveId = state.activeTabByWorkspace[rightKey];
                nextActiveTabByWorkspace[rightKey] = rightTabs.some(
                    (tab) => tab.id === currentRightActiveId,
                )
                    ? currentRightActiveId
                    : rightTabs[0].id;
            }

            if (tabs.length === 0) {
                return withoutRemovedStatuses(state, {
                    tabsByWorkspace: nextTabsByWorkspace,
                    activeTabByWorkspace: nextActiveTabByWorkspace,
                });
            }

            const currentActiveId = state.activeTabByWorkspace[workspaceKey];
            nextTabsByWorkspace[workspaceKey] = tabs;
            nextActiveTabByWorkspace[workspaceKey] = tabs.some((tab) => tab.id === currentActiveId)
                ? currentActiveId
                : tabs[0].id;

            return withoutRemovedStatuses(state, {
                tabsByWorkspace: nextTabsByWorkspace,
                activeTabByWorkspace: nextActiveTabByWorkspace,
            });
        });
    },
}));

/** The workspace and tab showing a session, if any. */
export function findSessionTab(sessionId: string): { workspaceKey: string; tab: Tab } | null {
    for (const [workspaceKey, tabs] of Object.entries(useSessionStore.getState().tabsByWorkspace)) {
        const tab = tabs.find((candidate) => candidate.sessionId === sessionId);
        if (tab) return { workspaceKey, tab };
    }
    return null;
}

// Initialize all event subscriptions after store creation
initSessionSubscriptions(useSessionStore);

registerBackendReset("session-store", (backendId) => {
    bumpPendingRequestsEpoch(backendId);
    evictKeepingDrafts(() => useSdkSessionStore.getState().clearBackend(backendId));
    sdkStatusSessionsByBackend.delete(backendId);
    const keys = workspaceKeysByBackend.get(backendId) ?? new Set<string>();
    workspaceKeysByBackend.delete(backendId);
    if (masterBackendId === backendId) {
        keys.add("master");
        masterBackendId = null;
    }
    const drops = (key: string): boolean => keys.has(baseWorkspaceKey(key));

    const state = useSessionStore.getState();
    // Sessions this machine reported activity for, and those in its tabs.
    const sessions = new Set(sessionsOwnedBy(backendId));
    const tabsByWorkspace: Record<string, Tab[]> = {};
    for (const [key, tabs] of Object.entries(state.tabsByWorkspace)) {
        if (!drops(key)) {
            tabsByWorkspace[key] = tabs;
            continue;
        }
        for (const tab of tabs) if (tab.sessionId) sessions.add(tab.sessionId);
        // Browser and simulator tabs follow their registry's machine, which can
        // differ from the workspace's (the master workspace moves with primary).
        // Each registry store's own backend reset drops this machine's tabs.
        const registryTabs = tabs.filter((tab) => tab.browserTabId || tab.simTabId);
        if (registryTabs.length > 0) tabsByWorkspace[key] = registryTabs;
    }
    for (const sessionId of sessions) forgetSession(sessionId);

    useSessionStore.setState({
        tabsByWorkspace,
        activeTabByWorkspace: Object.fromEntries(
            Object.entries(state.activeTabByWorkspace).filter(([key]) => !drops(key)),
        ),
        sessionStatus: Object.fromEntries(
            Object.entries(state.sessionStatus).filter(([sessionId]) => !sessions.has(sessionId)),
        ),
        pendingRequestsBySession: Object.fromEntries(
            Object.entries(state.pendingRequestsBySession).filter(
                ([sessionId, entry]) => entry.backendId !== backendId && !sessions.has(sessionId),
            ),
        ),
        sdkOutcomes: Object.fromEntries(
            Object.entries(state.sdkOutcomes).filter(([sessionId]) => !sessions.has(sessionId)),
        ),
    });
});
