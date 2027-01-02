import {
    BoxRenderable,
    CliRenderEvents,
    TextAttributes,
    TextRenderable,
    type CliRenderer,
    type KeyEvent,
    type MouseEvent,
} from "@opentui/core";
import {
    AGENT_DISPLAY_NAMES,
    getFailedWorktreeRecovery,
    getWorktreeState,
    isAgentType,
    MSG,
    shortTabLabel,
} from "@taskflow/shared";
import type {
    ActionDefinition,
    AgentListResponse,
    AppSettings,
    Project,
    Notification,
    ResolvedAttribute,
    SessionCreatePayload,
    SessionCreateResponse,
    SessionMode,
    SessionRef,
    SessionResumeResponse,
    ShellListResponse,
    SystemClientsEvent,
    SystemInfo,
    Task,
} from "@taskflow/shared";
import type { FlowDefinition, Schedule } from "@taskflow/shared";
import type { FlowStore } from "../flows/store";
import { visibleDefinitions, flowOwnerId, ownerProjectId } from "../flows/model";
import type { ScheduleStore } from "../schedules/store";
import type { GitStore } from "../git/store";
import type { GitChange } from "../git/model";
import type { SettingsStore } from "../settings/store";
import type { NotificationStore } from "../notifications/store";
import type { ProjectStore } from "../projects/store";
import type { ArchiveStore } from "../archive/store";
import type { NetLike } from "../net/client";
import { MachineOfflineError } from "../net/offline-guard";
import {
    repositoryPathForOwner,
    repositoryTargetIdForOwner,
    resolvedTaskAttributes,
} from "../tasks/model";
import type { TaskDetailStore } from "../tasks/store";
import {
    buildSessionCreatePayload,
    buildSessionPickerItems,
    type SessionPickerItem,
} from "../sessions/create-model";
import {
    MASTER_OWNER,
    ownerRequest,
    ownerKey,
    resolveOwner,
    sessionsForOwner,
    type SessionOwner,
} from "../sessions/owner";
import type { SessionBridge } from "./session-bridge";
import { Confirm } from "./confirm";
import { FlowInput } from "./flow-input";
import { FlowLibrary, type LibraryTab } from "./flow-library";
import { FlowRun } from "./flow-run";
import { GitChanges } from "./git-changes";
import { GitCommit } from "./git-commit";
import { Help } from "./help";
import { LinkedProjects } from "./linked-projects";
import { ProjectAdd } from "./project-add";
import { Schedules } from "./schedules";
import { SELECTED_TEXT_STYLE } from "./selection-style";
import { SessionPicker } from "./session-picker";
import { Settings } from "./settings";
import { Notifications } from "./notifications";
import { OwnerFilter } from "./owner-filter";
import { TaskCreate } from "./task-create";
import { TaskDetail } from "./task-detail";
import {
    COMMAND_METADATA,
    KeyRouter,
    commandForUiKey,
    commandHint,
    deliverKeyToView,
    prepareForEmbeddedTerminal,
    type FocusTarget,
    type UiCommand,
    type UiCommandKind,
} from "./keys";

interface StoreLike {
    readonly masterSessions: readonly SessionRef[];
    readonly projects: readonly Project[];
    readonly tasks: readonly Task[];
    tasksFor(projectId: string): Task[];
    projectById(projectId: string): Project | null;
    taskById(taskId: string): Task | null;
    applyServerTask(task: Task): void;
    applyTask(task: Task): void;
    load(): Promise<void>;
    onChange(listener: () => void): () => void;
}

interface SessionBridgeLike {
    readonly renderable: SessionBridge["renderable"];
    reconnect(): Promise<void>;
    setActive(active: boolean, cols?: number, rows?: number): void;
    focus(): void;
    blur(): void;
    destroy(): void;
}

/** Whether the machine can be reached. `stopped`: reachable host, no backend, no retry. */
type MachineStatus =
    | { state: "online" }
    | { state: "offline"; reason: string }
    | { state: "stopped"; reason: string };

interface InjectedSession {
    id: string;
    label: string;
    type?: SessionRef["type"];
    mode?: SessionMode;
    state?: NonNullable<SessionRef["state"]>;
    nativeSessionId?: string;
    bridge: SessionBridgeLike | null;
}

interface OpenTuiAppDeps {
    renderer: CliRenderer;
    /** Whether the backend runs on this machine. Commands marked `localOnly` need it. */
    local: boolean;
    net: NetLike;
    store: StoreLike;
    sessions?: InjectedSession[];
    onOwnerChange?: (owner: SessionOwner, sessions: readonly SessionRef[]) => void;
    onSessionSelect?: (sessionId: string) => void;
    onReconnect?: () => void;
    onCreate?: (owner: SessionOwner, payload: SessionCreatePayload) => Promise<string>;
    onClose?: (sessionId: string) => Promise<void>;
    onResume?: (sessionId: string, cols: number, rows: number) => Promise<void>;
    flowStore?: FlowStore;
    scheduleStore?: ScheduleStore;
    taskStore?: TaskDetailStore;
    gitStore?: GitStore;
    settingsStore?: SettingsStore;
    notificationStore?: NotificationStore;
    projectStore?: ProjectStore;
    archiveStore?: ArchiveStore;
    onRunAction?: (owner: SessionOwner, action: ActionDefinition) => Promise<string>;
    onEditRecord?: (
        kind: "flow" | "action" | "schedule",
        record: FlowDefinition | ActionDefinition | Schedule | null,
        owner: SessionOwner,
    ) => Promise<void>;
    onFocusSession?: (sessionId: string) => boolean;
    onEditTaskText?: (task: Task, field: "description" | "notes") => Promise<Task | null>;
    onQuit?: () => void;
    /** Shown as the main panel's title. */
    machineLabel?: string;
    onSwitchMachine?: () => void;
    /** Optional initial overlay blocking key input until the caller replaces or closes it. */
    initialOverlay?: KeyOverlay;
}

/**
 * A dialog owned outside the app and drawn above it, such as the machine
 * picker. While shown it reads keys before anything in the app, and its hints
 * fill the footer.
 */
interface KeyOverlay {
    readonly keyHints: string;
    handleKey(event: KeyEvent): void;
}

interface OverlayHandle {
    /** Redraw the footer after the overlay changed without a key press. */
    refresh(): void;
    close(): void;
}

interface SidebarRow {
    kind: "master" | "project" | "task";
    id: string;
    owner: SessionOwner;
    label: string;
    sessionCount: number;
    /** A project whose folder no longer exists; drawn with a `!` marker. */
    missing: boolean;
}

// How long a legacy terminal's Escape waits for a second one (the double
// Escape that returns to app controls) before it goes to the session. It must
// cover a human double tap; Kitty terminals use Ctrl+Escape and never wait.
const ESCAPE_IDLE_MS = 300;

function cleanLabel(label: string): string {
    let result = "";
    for (const char of label) {
        const code = char.codePointAt(0) ?? 0;
        result += code < 0x20 || (code >= 0x7f && code <= 0x9f) ? "�" : char;
    }
    return result;
}

/** Where `buildRows` takes each project's tasks from, and how it lays them out. */
interface RowSource {
    includeMaster: boolean;
    tasksFor(projectId: string): readonly Task[];
    omitEmptyProjects: boolean;
    nestSubtasks: boolean;
}

/** The commands an archive sidebar row supports; archive mode ignores the rest. */
const ARCHIVE_COMMANDS: ReadonlySet<UiCommandKind> = new Set<UiCommandKind>([
    "move",
    "open",
    "task-detail",
    "archive-toggle",
    "task-unarchive",
    "task-delete",
    "filter",
    "zoom",
    "machines",
    "help",
    "quit",
]);

function activeRowSource(store: StoreLike): RowSource {
    return {
        includeMaster: true,
        tasksFor: (projectId) => store.tasksFor(projectId),
        omitEmptyProjects: false,
        nestSubtasks: false,
    };
}

/** Each subtask directly after its parent. A subtask whose parent is absent stays top level. */
function nestTasks(tasks: readonly Task[]): Array<{ task: Task; nested: boolean }> {
    const ids = new Set(tasks.map((task) => task.id));
    const childrenByParent = new Map<string, Task[]>();
    for (const task of tasks) {
        if (task.parentId && ids.has(task.parentId)) {
            let children = childrenByParent.get(task.parentId);
            if (!children) {
                children = [];
                childrenByParent.set(task.parentId, children);
            }
            children.push(task);
        }
    }
    const entries: Array<{ task: Task; nested: boolean }> = [];
    for (const task of tasks) {
        if (task.parentId && ids.has(task.parentId)) continue;
        entries.push({ task, nested: false });
        const children = childrenByParent.get(task.id);
        if (children) {
            for (const child of children) entries.push({ task: child, nested: true });
        }
    }
    return entries;
}

function buildRows(
    store: StoreLike,
    collapsedProjectIds: ReadonlySet<string> = new Set(),
    filter = "",
    source: RowSource = activeRowSource(store),
): SidebarRow[] {
    const query = filter.trim().toLowerCase();
    const matches = (task: Task): boolean => cleanLabel(task.title).toLowerCase().includes(query);
    const masterRow: SidebarRow = {
        kind: "master",
        id: "master",
        owner: MASTER_OWNER,
        label: "Master Workspace",
        sessionCount: store.masterSessions.length,
        missing: false,
    };
    const rows: SidebarRow[] =
        source.includeMaster && (query === "" || masterRow.label.toLowerCase().includes(query))
            ? [masterRow]
            : [];
    for (const project of store.projects) {
        const label = cleanLabel(project.name);
        const tasks = source.tasksFor(project.id);
        if (source.omitEmptyProjects && tasks.length === 0) continue;
        const projectMatches = label.toLowerCase().includes(query);
        const entries = source.nestSubtasks
            ? nestTasks(tasks)
            : tasks.map((task) => ({ task, nested: false }));
        // A nested row stays when its parent matches, and a parent stays when one of its subtasks does.
        let matchingTasks = entries;
        if (query !== "" && !projectMatches) {
            const directMatchIds = new Set<string>();
            const parentWithMatchingChild = new Set<string>();
            for (const { task, nested } of entries) {
                if (matches(task)) {
                    directMatchIds.add(task.id);
                    if (nested && task.parentId) parentWithMatchingChild.add(task.parentId);
                }
            }
            matchingTasks = entries.filter(
                ({ task, nested }) =>
                    directMatchIds.has(task.id) ||
                    (nested && task.parentId !== undefined && directMatchIds.has(task.parentId)) ||
                    parentWithMatchingChild.has(task.id),
            );
        }
        if (query !== "" && !projectMatches && matchingTasks.length === 0) continue;
        rows.push({
            kind: "project",
            id: project.id,
            owner: { kind: "project", projectId: project.id },
            label,
            sessionCount: project.sessions.length,
            missing: project.locationValid === false,
        });
        if (query === "" && collapsedProjectIds.has(project.id)) continue;
        for (const { task, nested } of matchingTasks) {
            rows.push({
                kind: "task",
                id: task.id,
                owner: { kind: "task", taskId: task.id, projectId: project.id },
                label: `${nested ? "  └ " : ""}${cleanLabel(task.title)}`,
                sessionCount: task.sessions.length,
                missing: false,
            });
        }
    }
    return rows;
}

function rowSignature(rows: readonly SidebarRow[]): string {
    return rows
        .map(
            (row) =>
                `${row.kind}\u0000${row.id}\u0000${row.label}\u0000${String(row.sessionCount)}\u0000${String(row.missing)}`,
        )
        .join("\u0001");
}

class OpenTuiApp {
    readonly root: BoxRenderable;
    private readonly panels: BoxRenderable;
    private readonly sidebar: BoxRenderable;
    private readonly sidebarRowsBox: BoxRenderable;
    private readonly main: BoxRenderable;
    private readonly tabStrip: BoxRenderable;
    private readonly pane: BoxRenderable;
    private readonly footer: TextRenderable;
    private sessions: InjectedSession[];
    private readonly emptyState: TextRenderable;
    private readonly sdkState: TextRenderable;
    private readonly statusNotice: TextRenderable;
    private readonly keyRouter = new KeyRouter();
    private readonly disposers: Array<() => void> = [];
    private rows: SidebarRow[] = [];
    private rowsSignature = "";
    private selected = 0;
    private selectedOwnerState: SessionOwner = MASTER_OWNER;
    private activeSession = 0;
    private focusTarget: FocusTarget = "ui";
    private zoomed = false;
    private otherClients = 0;
    private clientsBroadcast = false;
    private escapeTimer: ReturnType<typeof setTimeout> | null = null;
    private destroyed = false;
    private picker: { view: SessionPicker; owner: SessionOwner } | null = null;
    private confirm: { view: Confirm; sessionId: string; ownerKey: string } | null = null;
    private readonly resumePending = new Set<string>();
    private readonly resumeErrors = new Map<string, string>();
    private mainView:
        | "sessions"
        | "task-detail"
        | "git-changes"
        | "settings"
        | "notifications"
        | "flow-library"
        | "flow-run"
        | "schedules" = "sessions";
    private productView:
        | TaskDetail
        | GitChanges
        | Settings
        | Notifications
        | FlowLibrary
        | FlowRun
        | Schedules
        | null = null;
    private taskCreate: TaskCreate | null = null;
    private gitCommit: GitCommit | null = null;
    private flowInput: FlowInput | null = null;
    private ownerFilter: OwnerFilter | null = null;
    private ownerFilterValue = "";
    private help: Help | null = null;
    private helpPreviousFocus: FocusTarget | null = null;
    private overlay: KeyOverlay | null = null;
    private productConfirm: { view: Confirm; resolve(value: boolean): void } | null = null;
    /** The open add-project, remove-project, linked-projects or delete-task dialog. */
    private projectDialog: ProjectAdd | LinkedProjects | Confirm | null = null;
    private schedulerEnabled = false;
    private pendingFlowOwnerKey: string | null = null;
    private sidebarColumns = 30;
    private collapsedProjectIds = new Set<string>();
    private sidebarMode: "active" | "archive" = "active";
    private machineStatus: MachineStatus = { state: "online" };
    /** Set by the first refused request of an offline period, cleared when back online. */
    private offlineNotice = false;
    /** Set when a this-machine-only command was refused, cleared by the next command. */
    private localOnlyNotice = false;

    constructor(private readonly deps: OpenTuiAppDeps) {
        this.sessions = deps.sessions ?? [];
        this.root = new BoxRenderable(deps.renderer, {
            id: "taskflow-root",
            width: "100%",
            height: "100%",
            flexDirection: "column",
        });
        this.panels = new BoxRenderable(deps.renderer, {
            id: "taskflow-panels",
            width: "100%",
            flexGrow: 1,
            flexDirection: "row",
            overflow: "hidden",
        });
        this.sidebar = new BoxRenderable(deps.renderer, {
            id: "sidebar",
            height: "100%",
            border: true,
            overflow: "hidden",
            onMouseScroll: (event) => {
                const direction = event.scroll?.direction;
                if (direction !== "up" && direction !== "down") return;
                event.preventDefault();
                event.stopPropagation();
                this.focusTarget = "ui";
                this.applyCommand({ kind: "move", delta: direction === "up" ? -1 : 1 });
                this.updateFocus();
            },
        });
        this.sidebarRowsBox = new BoxRenderable(deps.renderer, {
            id: "sidebar-rows",
            width: "100%",
            flexDirection: "column",
        });
        this.main = new BoxRenderable(deps.renderer, {
            id: "main",
            height: "100%",
            flexGrow: 1,
            flexDirection: "column",
            border: true,
            title: deps.machineLabel,
            overflow: "hidden",
        });
        this.tabStrip = new BoxRenderable(deps.renderer, {
            id: "tabs",
            width: "100%",
            height: 1,
            flexDirection: "row",
            overflow: "hidden",
        });
        this.pane = new BoxRenderable(deps.renderer, {
            id: "session-pane",
            width: "100%",
            flexGrow: 1,
            overflow: "hidden",
        });
        this.emptyState = new TextRenderable(deps.renderer, {
            id: "empty-sessions",
            content: "No sessions. Press s to start one.",
            width: "100%",
            height: 1,
            selectable: false,
        });
        this.sdkState = new TextRenderable(deps.renderer, {
            id: "sdk-session-state",
            content: "",
            position: "absolute",
            top: 0,
            left: 0,
            width: "100%",
            height: 2,
            wrapMode: "word",
            selectable: false,
            visible: false,
        });
        this.statusNotice = new TextRenderable(deps.renderer, {
            id: "session-status-notice",
            content: "",
            position: "absolute",
            top: 0,
            left: 0,
            width: "100%",
            height: 1,
            zIndex: 30,
            ...SELECTED_TEXT_STYLE,
            selectable: false,
            visible: false,
        });
        this.footer = new TextRenderable(deps.renderer, {
            id: "keyboard-footer",
            content: "",
            width: "100%",
            height: 1,
            flexShrink: 0,
            truncate: true,
            wrapMode: "none",
            attributes: TextAttributes.DIM,
            selectable: false,
        });

        this.sidebar.add(this.sidebarRowsBox);
        this.main.add(this.tabStrip);
        this.main.add(this.pane);
        this.panels.add(this.sidebar);
        this.panels.add(this.main);
        this.root.add(this.panels);
        this.root.add(this.footer);
        deps.renderer.root.add(this.root);
        for (const session of this.sessions) {
            if (session.bridge) {
                const bridge = session.bridge;
                bridge.renderable.onTerminalFocus = () => this.onTerminalRenderableFocus(bridge);
                this.pane.add(bridge.renderable);
            }
        }
        if (deps.initialOverlay) {
            this.overlay = deps.initialOverlay;
        }
        if (this.sessions.length === 0) this.pane.add(this.emptyState);
        this.pane.add(this.sdkState);
        this.pane.add(this.statusNotice);

        const onKey = (event: KeyEvent) => this.handleKey(event);
        deps.renderer.keyInput.on("keypress", onKey);
        deps.renderer.keyInput.on("keyrelease", onKey);
        this.disposers.push(() => {
            deps.renderer.keyInput.off("keypress", onKey);
            deps.renderer.keyInput.off("keyrelease", onKey);
        });

        const onResize = () => this.applyLayout();
        deps.renderer.on(CliRenderEvents.RESIZE, onResize);
        this.disposers.push(() => deps.renderer.off(CliRenderEvents.RESIZE, onResize));
        this.applyLayout();
        this.rebuildTabs();
        this.updateSessionVisibility();
        this.updateFooter();
    }

    async init(): Promise<void> {
        this.disposers.push(
            this.deps.store.onChange(() => {
                this.refreshRows();
                this.focusPendingFlowSession();
            }),
        );
        this.disposers.push(
            this.deps.net.onStatusChange(({ connected }) => {
                if (!connected) return;
                void this.deps.store.load().catch(() => undefined);
                void this.loadSystemInfo().catch(() => undefined);
                void this.loadProducts().catch(() => undefined);
                if (this.sidebarMode === "archive") this.reloadArchive();
                if (this.deps.onReconnect) this.deps.onReconnect();
                else {
                    for (const session of this.sessions)
                        void session.bridge?.reconnect().catch(() => undefined);
                }
            }),
        );
        if (this.deps.flowStore) {
            this.disposers.push(this.deps.flowStore.onChange(() => this.syncProductView()));
        }
        if (this.deps.scheduleStore) {
            this.disposers.push(this.deps.scheduleStore.onChange(() => this.syncProductView()));
        }
        if (this.deps.taskStore) {
            this.disposers.push(this.deps.taskStore.onChange(() => this.syncProductView()));
        }
        if (this.deps.gitStore) {
            this.disposers.push(this.deps.gitStore.onChange(() => this.syncProductView()));
        }
        if (this.deps.settingsStore) {
            this.disposers.push(
                this.deps.settingsStore.onChange(() => {
                    this.applyTuiSettings(this.deps.settingsStore?.settings ?? null);
                    this.syncProductView();
                }),
            );
        }
        if (this.deps.notificationStore) {
            this.disposers.push(
                this.deps.notificationStore.onChange(() => {
                    this.syncProductView();
                    this.updateFooter();
                }),
            );
        }
        this.disposers.push(
            this.deps.net.on(MSG.SYSTEM_CLIENTS, (payload) => {
                this.clientsBroadcast = true;
                this.setOtherClients(Math.max(0, (payload as SystemClientsEvent).count - 1));
            }),
        );

        const clientCount = this.deps.net
            .request<SystemClientsEvent>(MSG.SYSTEM_CLIENTS)
            .then((event) => {
                if (!this.clientsBroadcast) this.setOtherClients(Math.max(0, event.count - 1));
            })
            .catch(() => undefined);
        const systemInfo = this.loadSystemInfo().catch(() => undefined);
        await this.deps.store.load();
        await Promise.all([systemInfo, this.loadProducts()]);
        await clientCount;
        this.refreshRows(true);
    }

    private async loadSystemInfo(): Promise<void> {
        const info = await this.deps.net.request<SystemInfo>(MSG.SYSTEM_INFO);
        if (this.destroyed) return;
        this.schedulerEnabled = info.schedulerEnabled;
        if (this.mainView === "schedules") this.openSchedules();
    }

    private async loadProducts(): Promise<void> {
        const loads: Promise<void>[] = [];
        if (this.deps.flowStore) loads.push(this.deps.flowStore.loadDefinitions());
        if (this.deps.settingsStore) loads.push(this.deps.settingsStore.loadSettings());
        if (this.deps.notificationStore) loads.push(this.deps.notificationStore.load());
        loads.push(this.loadOwnerProducts());
        await Promise.all(loads);
    }

    private async loadOwnerProducts(): Promise<void> {
        // Flows, schedules and Git belong to active owners only.
        if (this.sidebarMode === "archive") return;
        await Promise.all([
            this.deps.flowStore?.loadRun(this.selectedOwnerState) ?? Promise.resolve(),
            this.deps.scheduleStore?.load(ownerProjectId(this.selectedOwnerState) ?? undefined) ??
                Promise.resolve(),
            this.selectedOwnerState.kind === "task" && this.mainView === "task-detail"
                ? (this.deps.taskStore?.loadLogs(this.selectedOwnerState.taskId) ??
                  Promise.resolve())
                : Promise.resolve(),
            this.mainView === "git-changes" ? this.loadSelectedRepository() : Promise.resolve(),
        ]);
    }

    private loadSelectedRepository(): Promise<void> {
        const path = repositoryPathForOwner(this.selectedOwnerState, this.deps.store);
        const targetId = repositoryTargetIdForOwner(this.selectedOwnerState, this.deps.store);
        if (!path || !targetId || !this.deps.gitStore) return Promise.resolve();
        return this.deps.gitStore.loadStatus(path, targetId);
    }

    /** `previousOwnerKey` names the owner a caller replaced just before this refresh. */
    private refreshRows(force = false, previousOwnerKey = ownerKey(this.selectedOwnerState)): void {
        const archive = this.sidebarMode === "archive";
        // Collapsing is an active-sidebar setting; the archive has no way to expand a project.
        const rows = buildRows(
            this.deps.store,
            archive ? new Set() : this.collapsedProjectIds,
            this.ownerFilterValue,
            this.rowSource(),
        );
        const signature = rowSignature(rows);
        if (archive) {
            // `resolveOwner` accepts only active tasks, so keep the selection while its row exists.
            if (!rows.some((row) => ownerKey(row.owner) === previousOwnerKey)) {
                this.selectedOwnerState = rows.length > 0 ? rows[0].owner : MASTER_OWNER;
            }
        } else {
            if (
                this.ownerFilterValue === "" &&
                this.selectedOwnerState.kind === "task" &&
                this.collapsedProjectIds.has(this.selectedOwnerState.projectId)
            ) {
                this.selectedOwnerState = {
                    kind: "project",
                    projectId: this.selectedOwnerState.projectId,
                };
            }
            this.selectedOwnerState = resolveOwner(this.deps.store, this.selectedOwnerState);
            if (
                rows.length > 0 &&
                !rows.some((row) => ownerKey(row.owner) === ownerKey(this.selectedOwnerState))
            ) {
                this.selectedOwnerState = rows[0].owner;
            }
        }
        const ownerChanged = previousOwnerKey !== ownerKey(this.selectedOwnerState);
        if (
            this.picker &&
            ownerKey(resolveOwner(this.deps.store, this.picker.owner)) !==
                ownerKey(this.picker.owner)
        ) {
            this.closeSessionPicker(this.picker.view);
        }
        this.deps.onOwnerChange?.(
            this.selectedOwnerState,
            this.ownerSessions(this.selectedOwnerState),
        );
        if (ownerChanged) {
            this.deps.taskStore?.selectTask(
                this.selectedOwnerState.kind === "task" ? this.selectedOwnerState.taskId : null,
            );
            void this.loadOwnerProducts().catch(() => undefined);
            if (this.mainView === "task-detail") {
                if (this.selectedOwnerState.kind === "task") this.openTaskDetail();
                else this.showSessions();
            } else if (this.mainView === "git-changes") this.openGitChanges();
            else if (this.mainView === "settings") this.syncProductView();
            else if (this.mainView === "flow-run") this.openFlowLibrary();
            else this.syncProductView();
        }
        if (!ownerChanged && this.productView) this.syncProductView();
        if (!force && signature === this.rowsSignature && !ownerChanged) return;
        this.rows = rows;
        this.rowsSignature = signature;
        const selectedKey = ownerKey(this.selectedOwnerState);
        const selectedIndex = rows.findIndex((row) => ownerKey(row.owner) === selectedKey);
        this.selected = selectedIndex === -1 ? 0 : selectedIndex;
        this.rebuildSidebar();
        this.deps.renderer.requestRender();
    }

    private rowSource(): RowSource {
        const archive = this.deps.archiveStore;
        if (this.sidebarMode !== "archive" || !archive) return activeRowSource(this.deps.store);
        return {
            includeMaster: false,
            tasksFor: (projectId) => archive.tasks().filter((task) => task.projectId === projectId),
            omitEmptyProjects: true,
            nestSubtasks: true,
        };
    }

    /** Archived owners have no live sessions. */
    private ownerSessions(owner: SessionOwner): readonly SessionRef[] {
        return this.sidebarMode === "archive" ? [] : sessionsForOwner(this.deps.store, owner);
    }

    private applyTuiSettings(settings: AppSettings | null): void {
        if (!settings) return;
        this.sidebarColumns = Math.min(
            60,
            Math.max(16, Math.round(settings.layout.panels.sidebarWidth / 8)),
        );
        this.collapsedProjectIds = new Set(settings.layout.panels.collapsedProjectIds);
        this.refreshRows(true);
        this.applyLayout();
    }

    private clearChildren(parent: BoxRenderable): void {
        for (const child of [...parent.getChildren()]) child.destroyRecursively();
    }

    private rebuildSidebar(): void {
        this.clearChildren(this.sidebarRowsBox);
        for (const [index, row] of this.rows.entries()) {
            const attrs = row.kind !== "task" ? TextAttributes.BOLD : 0;
            const container = new BoxRenderable(this.deps.renderer, {
                width: "100%",
                height: 1,
                flexDirection: "row",
                onMouseDown: (event) => this.selectSidebarRow(index, event),
            });
            const badge = row.sessionCount > 0 ? ` ${String(row.sessionCount)}` : "";
            const label = new TextRenderable(this.deps.renderer, {
                content: `${row.kind === "task" ? "  " : ""}${row.missing ? "! " : ""}${row.label}`,
                height: 1,
                flexGrow: 1,
                flexShrink: 1,
                truncate: true,
                wrapMode: "none",
                selectable: false,
                attributes: attrs,
                ...(index === this.selected ? SELECTED_TEXT_STYLE : {}),
            });
            container.add(label);
            if (badge !== "") {
                container.add(
                    new TextRenderable(this.deps.renderer, {
                        content: badge,
                        width: badge.length,
                        height: 1,
                        flexShrink: 0,
                        selectable: false,
                        attributes: attrs,
                        ...(index === this.selected ? SELECTED_TEXT_STYLE : {}),
                    }),
                );
            }
            this.sidebarRowsBox.add(container);
        }
        this.keepSelectionVisible();
    }

    private rebuildTabs(): void {
        this.clearChildren(this.tabStrip);
        for (const [index, session] of this.sessions.entries()) {
            this.tabStrip.add(
                new TextRenderable(this.deps.renderer, {
                    content: ` ${shortTabLabel(cleanLabel(session.label))}${
                        session.mode === "sdk" ? " [sdk]" : ""
                    }${
                        session.state === "interrupted"
                            ? " [interrupted]"
                            : session.state === "resuming"
                              ? " [resuming]"
                              : ""
                    } `,
                    height: 1,
                    flexShrink: 0,
                    truncate: true,
                    wrapMode: "none",
                    selectable: false,
                    ...(index === this.activeSession ? SELECTED_TEXT_STYLE : {}),
                    onMouseDown: (event) => this.selectSession(index, event),
                }),
            );
        }
        if (this.otherClients > 0) {
            const text = ` ${String(this.otherClients)} other client(s) attached `;
            this.tabStrip.add(
                new TextRenderable(this.deps.renderer, {
                    id: "client-warning",
                    content: text,
                    width: text.length,
                    height: 1,
                    position: "absolute",
                    right: 0,
                    top: 0,
                    zIndex: 10,
                    ...SELECTED_TEXT_STYLE,
                    selectable: false,
                    onMouseDown: (event) => {
                        event.preventDefault();
                        event.stopPropagation();
                    },
                }),
            );
        }
    }

    private setOtherClients(count: number): void {
        if (count === this.otherClients) return;
        this.otherClients = count;
        this.rebuildTabs();
        this.deps.renderer.requestRender();
    }

    private selectSidebarRow(index: number, event?: MouseEvent): void {
        if (index < 0 || index >= this.rows.length) return;
        event?.preventDefault();
        event?.stopPropagation();
        const changed = index !== this.selected;
        this.selected = index;
        this.selectedOwnerState = this.rows[index].owner;
        this.focusTarget = "ui";
        if (changed) this.rebuildSidebar();
        if (changed) {
            this.deps.onOwnerChange?.(
                this.selectedOwnerState,
                this.ownerSessions(this.selectedOwnerState),
            );
            if (this.mainView === "flow-run") this.openFlowLibrary();
            else this.syncProductView();
            void this.loadOwnerProducts()
                .catch(() => undefined)
                .then(() => {
                    if (this.mainView === "flow-run") this.openFlowProduct();
                    else this.syncProductView();
                });
        }
        this.updateFocus();
        this.deps.renderer.requestRender();
    }

    private selectSession(index: number, event?: MouseEvent): void {
        if (index < 0 || index >= this.sessions.length) return;
        event?.preventDefault();
        event?.stopPropagation();
        if (index === this.activeSession && this.focusTarget === "session") return;
        this.activeSession = index;
        this.deps.onSessionSelect?.(this.sessions[index].id);
        this.focusTarget = this.sessions[index].bridge ? "session" : "ui";
        this.rebuildTabs();
        this.updateSessionVisibility();
        this.updateStatusNotice();
        this.updateFocus();
        this.deps.renderer.requestRender();
    }

    private hasBlockingView(): boolean {
        return Boolean(
            this.overlay ||
            this.productConfirm ||
            this.confirm ||
            this.projectDialog ||
            this.picker ||
            this.taskCreate ||
            this.gitCommit ||
            this.flowInput ||
            this.ownerFilter ||
            this.help ||
            this.mainView !== "sessions",
        );
    }

    private onTerminalRenderableFocus(bridge: SessionBridgeLike): void {
        if (this.destroyed) return;
        if (this.hasBlockingView()) {
            bridge.blur();
            return;
        }
        if (this.activeBridge() !== bridge || this.focusTarget === "session") return;
        this.focusTarget = "session";
        this.updateFooter();
        this.deps.renderer.requestRender();
    }

    private handleKey(event: KeyEvent): void {
        if (this.overlay) {
            deliverKeyToView(event, this.overlay);
            this.updateFooter();
            return;
        }
        if (this.productConfirm) {
            deliverKeyToView(event, this.productConfirm.view);
            this.updateFooter();
            return;
        }
        if (this.confirm) {
            deliverKeyToView(event, this.confirm.view);
            this.updateFooter();
            return;
        }
        if (this.projectDialog) {
            event.preventDefault();
            event.stopPropagation();
            this.projectDialog.handleKey(event);
            this.updateFooter();
            return;
        }
        if (this.picker) {
            event.preventDefault();
            event.stopPropagation();
            this.picker.view.handleKey(event);
            this.updateFooter();
            return;
        }
        if (this.taskCreate) {
            event.preventDefault();
            event.stopPropagation();
            this.taskCreate.handleKey(event);
            this.updateFooter();
            return;
        }
        if (this.gitCommit) {
            event.preventDefault();
            event.stopPropagation();
            this.gitCommit.handleKey(event);
            this.updateFooter();
            return;
        }
        if (this.flowInput) {
            event.preventDefault();
            event.stopPropagation();
            this.flowInput.handleKey(event);
            this.updateFooter();
            return;
        }
        if (this.ownerFilter) {
            event.preventDefault();
            event.stopPropagation();
            this.ownerFilter.handleKey(event);
            this.updateFooter();
            return;
        }
        if (this.help) {
            event.preventDefault();
            event.stopPropagation();
            this.help.handleKey(event);
            this.updateFooter();
            return;
        }
        if (this.mainView !== "sessions" && this.productView) {
            const capturesText =
                this.productView instanceof TaskDetail && this.productView.capturesText;
            if (!capturesText && commandForUiKey(event)?.kind === "help") {
                event.preventDefault();
                event.stopPropagation();
                this.openHelp();
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            this.productView.handleKey(event);
            this.updateFooter();
            return;
        }
        if (this.escapeTimer !== null) {
            clearTimeout(this.escapeTimer);
            this.escapeTimer = null;
        }
        const route = this.keyRouter.route(this.focusTarget, event);
        if (route.kind === "pass") {
            // The bridge swallows failed input requests, so without this the
            // keys would vanish with no sign of why.
            if (this.focusTarget === "session" && this.machineStatus.state !== "online") {
                event.preventDefault();
                event.stopPropagation();
                this.showOfflineNotice();
                return;
            }
            if (route.before) {
                this.activeBridge()?.renderable.handleKeyPress(
                    prepareForEmbeddedTerminal(route.before),
                );
            }
            prepareForEmbeddedTerminal(event);
            return;
        }

        event.preventDefault();
        event.stopPropagation();
        if (route.kind === "hold-escape") {
            this.escapeTimer = setTimeout(() => {
                this.escapeTimer = null;
                const held = this.keyRouter.takeHeldEscape();
                if (
                    held &&
                    this.focusTarget === "session" &&
                    this.machineStatus.state === "online"
                ) {
                    this.activeBridge()?.renderable.handleKeyPress(
                        prepareForEmbeddedTerminal(held),
                    );
                }
            }, ESCAPE_IDLE_MS);
            return;
        }
        if (route.kind === "switch-focus") {
            this.focusTarget = this.focusTarget === "ui" && this.activeBridge() ? "session" : "ui";
            this.updateFocus();
            this.updateFooter();
            this.deps.renderer.requestRender();
            return;
        }
        if (route.kind === "command") this.applyCommand(route.command);
    }

    /** The one check for `localOnly` commands, shared by dispatch and the footer. */
    private canRun(command: UiCommandKind): boolean {
        return (
            this.deps.local ||
            COMMAND_METADATA.find((candidate) => candidate.kind === command)?.localOnly !== true
        );
    }

    private applyCommand(command: UiCommand): void {
        this.localOnlyNotice = !this.canRun(command.kind);
        if (this.localOnlyNotice) {
            this.updateFooter();
            this.deps.renderer.requestRender();
            return;
        }
        if (this.sidebarMode === "archive" && !ARCHIVE_COMMANDS.has(command.kind)) return;
        switch (command.kind) {
            case "move": {
                if (this.rows.length === 0) return;
                const next = Math.max(
                    0,
                    Math.min(this.rows.length - 1, this.selected + command.delta),
                );
                if (next === this.selected) return;
                this.selected = next;
                this.selectedOwnerState = this.rows[this.selected].owner;
                this.rebuildSidebar();
                this.deps.onOwnerChange?.(
                    this.selectedOwnerState,
                    this.ownerSessions(this.selectedOwnerState),
                );
                if (this.mainView === "flow-run") this.openFlowLibrary();
                else this.syncProductView();
                void this.loadOwnerProducts()
                    .catch(() => undefined)
                    .then(() => this.syncProductView());
                break;
            }
            case "select-tab":
                if (command.index >= this.sessions.length) return;
                this.activeSession = command.index;
                this.deps.onSessionSelect?.(this.sessions[command.index].id);
                this.rebuildTabs();
                this.updateSessionVisibility();
                this.updateStatusNotice();
                break;
            case "open":
                if (this.sidebarMode === "active" && this.sessions.length > 0) {
                    if (this.activeBridge()) {
                        this.focusTarget = "session";
                        this.updateFocus();
                    }
                } else {
                    this.openTaskDetail();
                }
                break;
            case "create":
                this.openSessionPicker();
                break;
            case "close":
                this.openCloseConfirm();
                break;
            case "resume":
                this.resumeActiveSession();
                break;
            case "flows":
                this.openFlowProduct();
                break;
            case "schedules":
                this.openSchedules();
                break;
            case "task-detail":
                this.openTaskDetail();
                break;
            case "task-create":
                this.openTaskCreate();
                break;
            case "archive-toggle":
                this.toggleArchive();
                break;
            case "task-unarchive":
                this.unarchiveSelected();
                break;
            case "task-delete":
                this.openTaskDelete();
                break;
            case "project-add":
                this.openProjectAdd();
                break;
            case "project-remove":
                this.openProjectRemove();
                break;
            case "project-move-down":
                this.moveProject(1);
                break;
            case "project-move-up":
                this.moveProject(-1);
                break;
            case "project-links":
                this.openProjectLinks();
                break;
            case "git":
                this.openGitChanges();
                break;
            case "settings":
                this.openSettings();
                break;
            case "notifications":
                this.openNotifications();
                break;
            case "filter":
                this.openOwnerFilter();
                break;
            case "machines":
                this.deps.onSwitchMachine?.();
                break;
            case "help":
                this.openHelp();
                break;
            case "zoom":
                this.zoomed = !this.zoomed;
                this.applyLayout();
                break;
            case "quit":
                this.deps.onQuit?.();
                break;
            default:
                break;
        }
        this.updateFooter();
        this.deps.renderer.requestRender();
    }

    private mountProduct(
        view:
            TaskDetail | GitChanges | Settings | Notifications | FlowLibrary | FlowRun | Schedules,
        kind: typeof this.mainView,
    ): void {
        this.productView?.destroy();
        this.productView = view;
        this.mainView = kind;
        this.tabStrip.visible = false;
        this.pane.add(view.renderable);
        this.focusTarget = "ui";
        this.updateSessionVisibility();
        this.updateFooter();
        this.deps.renderer.requestRender();
    }

    /** The main panel's title carries the status: `<label> offline: <reason>`. */
    setMachineStatus(status: MachineStatus): void {
        if (this.destroyed) return;
        this.machineStatus = status;
        this.main.title =
            status.state === "online"
                ? this.deps.machineLabel
                : `${this.machineName()} offline: ${status.reason}`;
        if (status.state === "online") this.offlineNotice = false;
        this.updateFooter();
        this.deps.renderer.requestRender();
    }

    private machineName(): string {
        return this.deps.machineLabel ?? "This machine";
    }

    private showOfflineNotice(): void {
        if (this.destroyed || this.offlineNotice || this.machineStatus.state === "online") return;
        this.offlineNotice = true;
        this.updateFooter();
        this.deps.renderer.requestRender();
    }

    /** For callbacks whose view reports the failure itself: still raise the offline notice. */
    private noticeOffline<T>(work: Promise<T>): Promise<T> {
        return work.catch((error: unknown) => {
            this.errorMessage(error);
            throw error;
        });
    }

    showOverlay(overlay: KeyOverlay): OverlayHandle {
        this.overlay = overlay;
        const redraw = (): void => {
            if (this.destroyed) return;
            this.updateFooter();
            this.deps.renderer.requestRender();
        };
        redraw();
        return {
            refresh: () => {
                if (this.overlay === overlay) redraw();
            },
            close: () => {
                if (this.overlay !== overlay) return;
                this.overlay = null;
                redraw();
            },
        };
    }

    private openHelp(): void {
        if (this.help) return;
        this.helpPreviousFocus = this.focusTarget;
        const view = new Help({
            renderer: this.deps.renderer,
            onClose: () => this.closeHelp(),
            onStateChange: () => {
                this.updateFooter();
                this.deps.renderer.requestRender();
            },
        });
        this.help = view;
        this.pane.add(view.renderable);
        this.focusTarget = "ui";
        this.updateSessionVisibility();
        this.updateFooter();
        this.deps.renderer.requestRender();
    }

    private openOwnerFilter(): void {
        if (this.ownerFilter) return;
        const view = new OwnerFilter({
            renderer: this.deps.renderer,
            initialValue: this.ownerFilterValue,
            onCancel: () => this.closeOwnerFilter(view),
            onSubmit: (value) => {
                this.ownerFilterValue = value;
                this.closeOwnerFilter(view);
                this.refreshRows(true);
            },
            onStateChange: () => {
                this.updateFooter();
                this.deps.renderer.requestRender();
            },
        });
        this.ownerFilter = view;
        this.root.add(view.renderable);
        this.updateFooter();
        this.deps.renderer.requestRender();
    }

    private closeOwnerFilter(view: OwnerFilter): void {
        if (this.ownerFilter !== view) return;
        this.ownerFilter = null;
        view.destroy();
        this.updateFooter();
        this.deps.renderer.requestRender();
    }

    private closeHelp(): void {
        const view = this.help;
        if (!view) return;
        this.help = null;
        view.destroy();
        this.focusTarget = this.helpPreviousFocus ?? "ui";
        this.helpPreviousFocus = null;
        this.updateSessionVisibility();
        this.updateFooter();
        this.deps.renderer.requestRender();
    }

    private showSessions(focusSession = false): void {
        if (this.gitCommit) {
            this.gitCommit.destroy();
            this.gitCommit = null;
        }
        this.productView?.destroy();
        this.productView = null;
        this.mainView = "sessions";
        this.deps.taskStore?.selectTask(null);
        this.tabStrip.visible = true;
        this.focusTarget = focusSession && this.activeBridge() ? "session" : "ui";
        this.updateSessionVisibility();
        this.updateFooter();
        this.deps.renderer.requestRender();
    }

    private openTaskDetail(): void {
        if (this.selectedOwnerState.kind !== "task") return;
        const task = this.ownerTask(this.selectedOwnerState.taskId);
        if (!task) return;
        const project = this.deps.store.projectById(task.projectId);
        const view = new TaskDetail({
            renderer: this.deps.renderer,
            task,
            project,
            attributes: this.taskAttributes(task),
            logs: this.deps.taskStore?.logsFor(task.id) ?? [],
            readOnly: this.sidebarMode === "archive",
            onEditTitle: (title) => void this.updateTaskTitle(view, task.id, title),
            onEditDescription: () => void this.editTaskText(view, task.id, "description"),
            onEditNotes: () => void this.editTaskText(view, task.id, "notes"),
            onCreateAttribute: (name, value) =>
                void this.createTaskAttribute(view, task.id, name, value),
            onUpdateAttribute: (attribute, value) =>
                void this.updateTaskAttribute(view, task.id, attribute.id, value),
            onDeleteAttribute: (attribute) =>
                void this.deleteTaskAttribute(view, task.id, attribute.id),
            onTogglePin: () => void this.toggleTaskPin(view, task.id),
            onArchive: () => void this.archiveTask(view, task.id),
            failedWorktreeError: () => this.failedWorktreeRecovery(task.id)?.error ?? null,
            onUseMainCheckout: () => void this.useMainCheckout(view, task.id),
            onClose: () => this.showSessions(),
            onStateChange: () => this.updateFooter(),
        });
        this.deps.taskStore?.selectTask(task.id);
        this.mountProduct(view, "task-detail");
        void this.deps.taskStore?.loadLogs(task.id).catch((error: unknown) => {
            if (this.productView === view) {
                view.setError(`Could not load task activity: ${this.errorMessage(error)}`);
            }
        });
    }

    /** The selected sidebar's task: the archive's copy while it is shown. */
    private ownerTask(taskId: string): Task | null {
        if (this.sidebarMode === "archive") {
            return this.deps.archiveStore?.tasks().find((task) => task.id === taskId) ?? null;
        }
        return this.deps.store.taskById(taskId);
    }

    /** An archived subtask's parent may be archived too, so the archive is searched first. */
    private taskAttributes(task: Task): ResolvedAttribute[] {
        const archive = this.deps.archiveStore;
        if (this.sidebarMode !== "archive" || !archive) {
            return resolvedTaskAttributes(task, this.deps.store);
        }
        return resolvedTaskAttributes(task, {
            projects: this.deps.store.projects,
            tasks: [...archive.tasks(), ...this.deps.store.tasks],
        });
    }

    private async editTaskText(
        view: TaskDetail,
        taskId: string,
        field: "description" | "notes",
    ): Promise<void> {
        if (this.destroyed || this.productView !== view || !this.deps.onEditTaskText) return;
        const task = this.deps.store.taskById(taskId);
        if (!task) return;
        if (!(await this.confirmTerminalEditor(`${field}.txt`))) return;
        if (this.destroyed || this.productView !== view) return;
        view.setPending(true);
        try {
            const updated = await this.deps.onEditTaskText(task, field);
            if (this.destroyed) return;
            if (updated) this.deps.store.applyServerTask(updated);
            else if (this.productView === view) view.setPending(false);
        } catch (error) {
            if (this.destroyed || this.productView !== view) return;
            view.setError(`Could not edit task: ${this.errorMessage(error)}`);
        }
    }

    private async updateTaskTitle(view: TaskDetail, taskId: string, title: string): Promise<void> {
        if (this.destroyed || this.productView !== view || !this.deps.taskStore) return;
        try {
            const updated = await this.deps.taskStore.update({ id: taskId, title });
            if (this.destroyed) return;
            this.deps.store.applyServerTask(updated);
        } catch (error) {
            if (this.destroyed || this.productView !== view) return;
            view.setError(`Could not update task: ${this.errorMessage(error)}`);
        }
    }

    private async createTaskAttribute(
        view: TaskDetail,
        taskId: string,
        name: string,
        value: string,
    ): Promise<void> {
        if (this.destroyed || this.productView !== view || !this.deps.taskStore) return;
        try {
            const updated = await this.deps.taskStore.createAttribute({ taskId, name, value });
            if (this.destroyed) return;
            this.deps.store.applyServerTask(updated);
        } catch (error) {
            if (this.destroyed || this.productView !== view) return;
            view.setError(`Could not create attribute: ${this.errorMessage(error)}`);
        }
    }

    private async updateTaskAttribute(
        view: TaskDetail,
        taskId: string,
        attrId: string,
        value: string,
    ): Promise<void> {
        if (this.destroyed || this.productView !== view || !this.deps.taskStore) return;
        try {
            const updated = await this.deps.taskStore.updateAttribute({ taskId, attrId, value });
            if (this.destroyed) return;
            this.deps.store.applyServerTask(updated);
        } catch (error) {
            if (this.destroyed || this.productView !== view) return;
            view.setError(`Could not update attribute: ${this.errorMessage(error)}`);
        }
    }

    private async deleteTaskAttribute(
        view: TaskDetail,
        taskId: string,
        attrId: string,
    ): Promise<void> {
        if (this.destroyed || this.productView !== view || !this.deps.taskStore) return;
        try {
            const updated = await this.deps.taskStore.deleteAttribute({ taskId, attrId });
            if (this.destroyed) return;
            this.deps.store.applyServerTask(updated);
        } catch (error) {
            if (this.destroyed || this.productView !== view) return;
            view.setError(`Could not delete attribute: ${this.errorMessage(error)}`);
        }
    }

    private async toggleTaskPin(view: TaskDetail, taskId: string): Promise<void> {
        if (this.destroyed || this.productView !== view || !this.deps.taskStore) return;
        const task = this.deps.store.taskById(taskId);
        if (!task) return;
        view.setPending(true);
        try {
            const updated = await this.deps.taskStore.update({
                id: task.id,
                pinned: !task.pinned,
            });
            if (this.destroyed) return;
            this.deps.store.applyServerTask(updated);
        } catch (error) {
            if (this.destroyed || this.productView !== view) return;
            view.setError(`Could not update task: ${this.errorMessage(error)}`);
        }
    }

    private async archiveTask(view: TaskDetail, taskId: string): Promise<void> {
        if (this.destroyed || this.productView !== view || !this.deps.taskStore) return;
        const task = this.deps.store.taskById(taskId);
        if (!task) return;
        const confirmed = await this.askProductConfirm(
            "Archive task",
            `Archive ${task.title}? This closes its sessions and active flows.`,
        );
        if (!confirmed || this.destroyed || this.productView !== view) return;
        view.setPending(true);
        try {
            const archived = await this.deps.taskStore.archive(task.id);
            if (this.destroyed) return;
            const previousOwnerKey = ownerKey(this.selectedOwnerState);
            if (this.productView === view) {
                this.selectedOwnerState = { kind: "project", projectId: task.projectId };
                this.showSessions();
            }
            this.deps.store.applyServerTask(archived);
            this.refreshRows(true, previousOwnerKey);
        } catch (error) {
            if (this.destroyed || this.productView !== view) return;
            view.setError(`Could not archive task: ${this.errorMessage(error)}`);
        }
    }

    /**
     * Same rules as the backend's TASK_DISABLE_FAILED_WORKTREE, over the live active tasks only.
     * The archive cache is loaded on demand and not kept current, and an archived subtask cannot
     * start sessions anyway; a restored one shows up here once it is active again.
     */
    private failedWorktreeRecovery(taskId: string) {
        const task = this.deps.store.taskById(taskId);
        if (!task) return null;
        return getFailedWorktreeRecovery(task, this.deps.store.tasks, []);
    }

    /**
     * True when the backend refused an agent launch because of the task's failed worktree: it
     * rejects with the worktree's setup error. Shell launches and other failures keep their error.
     */
    private launchBlockedByFailedWorktree(
        taskId: string,
        item: SessionPickerItem,
        error: unknown,
    ): boolean {
        const task = this.deps.store.taskById(taskId);
        return (
            item.kind === "agent" &&
            task !== null &&
            getWorktreeState(task.worktree) === "failed" &&
            error instanceof Error &&
            error.message === task.worktree.setupError &&
            this.failedWorktreeRecovery(taskId) !== null
        );
    }

    private async useMainCheckout(view: TaskDetail, taskId: string): Promise<void> {
        if (this.destroyed || this.productView !== view || !this.deps.taskStore) return;
        const recovery = this.failedWorktreeRecovery(taskId);
        const root = recovery ? this.deps.store.taskById(recovery.rootTaskId) : null;
        if (!recovery || !root) return;
        // The backend switches the whole group: the root task and every subtask.
        const hasSubtasks = this.deps.store.tasks.some((task) => task.parentId === root.id);
        const scope = hasSubtasks ? `${root.title} and its subtasks` : root.title;
        const confirmed = await this.askProductConfirm(
            "Use main checkout",
            `Stop using the failed worktree for ${scope}? New sessions run in the project's main checkout; the failed checkout stays on disk.`,
        );
        if (!confirmed || this.destroyed || this.productView !== view) return;
        view.setPending(true);
        try {
            const updated = await this.deps.taskStore.disableFailedWorktree(recovery.rootTaskId);
            if (this.destroyed) return;
            this.deps.store.applyServerTask(updated);
        } catch (error) {
            if (this.destroyed || this.productView !== view) return;
            view.setError(`Could not switch to the main checkout: ${this.errorMessage(error)}`);
        }
    }

    private openTaskCreate(): void {
        if (this.taskCreate || this.picker || this.confirm) return;
        let projectId: string;
        let parentId: string | undefined;
        if (this.selectedOwnerState.kind === "master") {
            this.showCommandNotice(" Select a project or top-level task before creating a task.");
            return;
        }
        if (this.selectedOwnerState.kind === "project") {
            projectId = this.selectedOwnerState.projectId;
        } else {
            const task = this.deps.store.taskById(this.selectedOwnerState.taskId);
            if (!task || task.parentId) {
                this.showCommandNotice(" Subtasks cannot have child tasks.");
                return;
            }
            projectId = task.projectId;
            parentId = task.id;
        }
        const view = new TaskCreate({
            renderer: this.deps.renderer,
            projectId,
            parentId,
            onCancel: () => this.closeTaskCreate(view),
            onSubmit: (payload) => void this.submitTaskCreate(view, payload),
            onStateChange: () => this.updateFooter(),
        });
        this.taskCreate = view;
        this.root.add(view.renderable);
        this.deps.renderer.requestRender();
    }

    private async submitTaskCreate(
        view: TaskCreate,
        payload: import("@taskflow/shared").TaskCreatePayload,
    ): Promise<void> {
        if (this.destroyed || this.taskCreate !== view || !this.deps.taskStore) return;
        try {
            const created = await this.deps.taskStore.create(payload);
            if (this.destroyed) return;
            if (this.taskCreate === view) {
                const previousOwnerKey = ownerKey(this.selectedOwnerState);
                this.selectedOwnerState = {
                    kind: "task",
                    taskId: created.id,
                    projectId: created.projectId,
                };
                this.closeTaskCreate(view);
                this.deps.store.applyServerTask(created);
                this.refreshRows(true, previousOwnerKey);
                this.openTaskDetail();
            } else {
                this.deps.store.applyServerTask(created);
            }
        } catch (error) {
            if (this.destroyed || this.taskCreate !== view) return;
            view.setError(`Could not create task: ${this.errorMessage(error)}`);
        }
    }

    private closeTaskCreate(view: TaskCreate): void {
        if (this.taskCreate !== view) return;
        this.taskCreate = null;
        view.destroy();
        this.updateFooter();
        this.deps.renderer.requestRender();
    }

    private selectedProject(): Project | null {
        return this.selectedOwnerState.kind === "project"
            ? this.deps.store.projectById(this.selectedOwnerState.projectId)
            : null;
    }

    private showProjectDialog(view: ProjectAdd | LinkedProjects | Confirm): void {
        this.projectDialog = view;
        this.root.add(view.renderable);
        this.updateFooter();
        this.deps.renderer.requestRender();
    }

    private closeProjectDialog(view: ProjectAdd | LinkedProjects | Confirm): void {
        if (this.projectDialog !== view) return;
        this.projectDialog = null;
        view.destroy();
        this.updateFooter();
        this.deps.renderer.requestRender();
    }

    private redrawProjectDialog(): void {
        this.updateFooter();
        this.deps.renderer.requestRender();
    }

    private openProjectAdd(): void {
        const store = this.deps.projectStore;
        if (!store || this.projectDialog) return;
        const view = new ProjectAdd({
            renderer: this.deps.renderer,
            onCancel: () => this.closeProjectDialog(view),
            onSubmit: (path, name) => {
                store.add(path, name).then(
                    (added) => {
                        if (this.projectDialog !== view) return;
                        this.closeProjectDialog(view);
                        this.selectOwner({ kind: "project", projectId: added.id });
                    },
                    (error: unknown) => {
                        if (this.projectDialog !== view) return;
                        view.setError(`Could not add project: ${this.errorMessage(error)}`);
                    },
                );
            },
            onStateChange: () => this.redrawProjectDialog(),
        });
        this.showProjectDialog(view);
    }

    private openProjectRemove(): void {
        const store = this.deps.projectStore;
        const project = this.selectedProject();
        if (!store || !project || this.projectDialog) return;
        const name = cleanLabel(project.name);
        const messageFor = (keep: boolean): string =>
            keep
                ? `Hide "${name}"? Its tasks stay available and adding the same folder again restores it.`
                : `Permanently remove "${name}" and delete all of its tasks? This cannot be undone.`;
        const view = new Confirm({
            renderer: this.deps.renderer,
            title: "Remove project",
            message: messageFor(true),
            messageFor,
            toggle: { label: "Keep project data", initial: true },
            onCancel: () => this.closeProjectDialog(view),
            onConfirm: (keep) => {
                const work = keep ? store.hide(project.id) : store.remove(project.id);
                work.then(
                    () => this.closeProjectDialog(view),
                    (error: unknown) => {
                        if (this.projectDialog !== view) return;
                        view.setError(
                            `Could not ${keep ? "hide" : "remove"} project: ${this.errorMessage(error)}`,
                        );
                    },
                );
            },
            onStateChange: () => this.redrawProjectDialog(),
        });
        this.showProjectDialog(view);
    }

    /** Swap the selected project with its visible neighbour. Nothing is sent at either end. */
    private moveProject(delta: -1 | 1): void {
        const store = this.deps.projectStore;
        const project = this.selectedProject();
        if (!store || !project) return;
        const ids = this.deps.store.projects.map((candidate) => candidate.id);
        const index = ids.indexOf(project.id);
        const target = index + delta;
        if (index === -1 || target < 0 || target >= ids.length) return;
        [ids[index], ids[target]] = [ids[target], ids[index]];
        store.reorder(ids).catch((error: unknown) => {
            this.showCommandNotice(` Could not reorder projects: ${this.errorMessage(error)}`);
        });
    }

    private openProjectLinks(): void {
        const store = this.deps.projectStore;
        const project = this.selectedProject();
        if (!store || !project || this.projectDialog) return;
        const view = new LinkedProjects({
            renderer: this.deps.renderer,
            project,
            projects: this.deps.store.projects,
            onSave: (links) => {
                store.setLinks(project.id, links).then(
                    (updated) => {
                        if (this.projectDialog === view)
                            view.setLinks(updated.linkedProjects ?? []);
                    },
                    (error: unknown) => {
                        if (this.projectDialog !== view) return;
                        view.setError(`Could not update links: ${this.errorMessage(error)}`);
                    },
                );
            },
            onClose: () => this.closeProjectDialog(view),
            onStateChange: () => this.redrawProjectDialog(),
        });
        this.showProjectDialog(view);
    }

    private toggleArchive(): void {
        if (!this.deps.archiveStore) return;
        if (this.sidebarMode === "archive") {
            this.leaveArchive();
            return;
        }
        this.sidebarMode = "archive";
        this.sidebar.title = "Archive";
        // Nothing is broadcast to the archive, so the last visit's rows may be stale.
        this.deps.archiveStore.clear();
        this.refreshRows(true);
        this.reloadArchive();
    }

    private leaveArchive(previousOwnerKey = ownerKey(this.selectedOwnerState)): void {
        this.sidebarMode = "active";
        this.sidebar.title = undefined;
        this.refreshRows(true, previousOwnerKey);
        // Archive mode suppressed owner product loads; refresh them even when the
        // selected owner key did not change (e.g. leaving archive on a project row).
        void this.loadOwnerProducts().catch(() => undefined);
    }

    /** Fetch the archive and redraw it. A failure is shown, never thrown. */
    private reloadArchive(): void {
        this.deps.archiveStore?.load().then(
            () => {
                if (!this.destroyed && this.sidebarMode === "archive") this.refreshRows(true);
            },
            (error: unknown) => {
                if (this.destroyed || this.sidebarMode !== "archive") return;
                this.showCommandNotice(
                    ` Could not load archived tasks: ${this.errorMessage(error)}`,
                );
            },
        );
    }

    private selectedArchivedTask(): Task | null {
        if (this.sidebarMode !== "archive" || this.selectedOwnerState.kind !== "task") return null;
        return this.ownerTask(this.selectedOwnerState.taskId);
    }

    /**
     * The response carries only the parent. It goes into the root store at once,
     * so it stays selectable even if the reload that picks up the restored
     * subtasks fails. The archive closes either way.
     */
    private unarchiveSelected(): void {
        const archive = this.deps.archiveStore;
        const task = this.selectedArchivedTask();
        if (!archive || !task) return;
        archive.unarchive(task.id).then(
            async (restored) => {
                this.deps.store.applyTask(restored);
                let loadError: unknown = null;
                try {
                    await this.deps.store.load();
                } catch (error) {
                    loadError = error;
                }
                if (this.destroyed) return;
                const previousOwnerKey = ownerKey(this.selectedOwnerState);
                this.selectedOwnerState = {
                    kind: "task",
                    taskId: restored.id,
                    projectId: restored.projectId,
                };
                this.leaveArchive(previousOwnerKey);
                if (loadError !== null) {
                    this.showCommandNotice(
                        ` Could not reload tasks: ${this.errorMessage(loadError)}`,
                    );
                }
            },
            (error: unknown) => {
                if (this.destroyed) return;
                this.showCommandNotice(` Could not restore task: ${this.errorMessage(error)}`);
            },
        );
    }

    private openTaskDelete(): void {
        const archive = this.deps.archiveStore;
        const task = this.selectedArchivedTask();
        if (!archive || !task || this.projectDialog) return;
        const subtasks = task.parentId
            ? 0
            : archive.tasks().filter((candidate) => candidate.parentId === task.id).length;
        const subtaskPhrase =
            subtasks === 0
                ? ""
                : ` and its ${String(subtasks)} subtask${subtasks === 1 ? "" : "s"}`;
        const branch =
            !task.parentId && task.worktree.enabled && task.worktree.path
                ? task.worktree.branch
                : null;
        const view = new Confirm({
            renderer: this.deps.renderer,
            title: "Delete task",
            message: `Permanently delete this task${subtaskPhrase}, their sessions, and all logs. This cannot be undone.`,
            ...(branch
                ? {
                      toggle: {
                          label: `Also delete worktree and branch (${cleanLabel(branch)})`,
                          initial: false,
                      },
                  }
                : {}),
            onCancel: () => this.closeProjectDialog(view),
            onConfirm: (deleteWorktree) => {
                archive.delete(task.id, deleteWorktree).then(
                    (outcome) => {
                        this.closeProjectDialog(view);
                        if (this.destroyed) return;
                        this.refreshRows(true);
                        if (outcome.outcome === "not-archived") {
                            this.showCommandNotice(" This task is no longer archived.");
                        }
                        if (outcome.cleanupError)
                            this.showCommandNotice(` ${outcome.cleanupError}`);
                    },
                    (error: unknown) => {
                        if (this.projectDialog !== view) return;
                        view.setError(`Could not delete task: ${this.errorMessage(error)}`);
                    },
                );
            },
            onStateChange: () => this.redrawProjectDialog(),
        });
        this.showProjectDialog(view);
    }

    private showCommandNotice(message: string): void {
        this.statusNotice.content = message;
        this.statusNotice.visible = true;
        this.updateFooter();
        this.deps.renderer.requestRender();
    }

    private openSettings(): void {
        const store = this.deps.settingsStore;
        if (!store) return;
        const view = new Settings({
            renderer: this.deps.renderer,
            settings: store.settings,
            choices: store.choices,
            projects: this.deps.store.projects,
            onSave: (item, value) => void this.saveSetting(view, item.payload(value)),
            onClose: () => this.showSessions(),
            onStateChange: () => this.updateFooter(),
        });
        this.mountProduct(view, "settings");
        void store.load().catch((error: unknown) => {
            if (this.productView === view) {
                view.setError(`Could not load settings: ${this.errorMessage(error)}`);
            }
        });
    }

    private async saveSetting(
        view: Settings,
        payload: import("@taskflow/shared").SettingsUpdatePayload,
    ): Promise<void> {
        if (this.destroyed || this.productView !== view || !this.deps.settingsStore) return;
        try {
            await this.deps.settingsStore.update(payload);
        } catch (error) {
            if (this.destroyed || this.productView !== view) return;
            view.setError(`Could not save setting: ${this.errorMessage(error)}`);
        }
    }

    private openNotifications(): void {
        const store = this.deps.notificationStore;
        if (!store) return;
        const view = new Notifications({
            renderer: this.deps.renderer,
            notifications: store.notifications,
            onOpen: (notification) => this.navigateNotification(notification),
            onMarkRead: (notification) => void this.markNotificationRead(view, notification),
            onMarkAllRead: () => void this.markAllNotificationsRead(view),
            onClearRead: () => void this.clearReadNotifications(view),
            onClose: () => this.showSessions(),
            onStateChange: () => this.updateFooter(),
        });
        this.mountProduct(view, "notifications");
    }

    private async markNotificationRead(
        view: Notifications,
        notification: Notification,
    ): Promise<void> {
        if (this.destroyed || this.productView !== view || !this.deps.notificationStore) return;
        if (notification.read) return;
        view.setPending(true);
        try {
            await this.deps.notificationStore.markRead(notification.id);
        } catch (error) {
            if (this.destroyed || this.productView !== view) return;
            view.setError(`Could not mark notification read: ${this.errorMessage(error)}`);
        }
    }

    private async markAllNotificationsRead(view: Notifications): Promise<void> {
        if (this.destroyed || this.productView !== view || !this.deps.notificationStore) return;
        view.setPending(true);
        try {
            await this.deps.notificationStore.markAllRead();
            if (this.destroyed || this.productView !== view) return;
            if (this.deps.notificationStore.unreadCount === 0) view.setPending(false);
        } catch (error) {
            if (this.destroyed || this.productView !== view) return;
            view.setError(`Could not mark notifications read: ${this.errorMessage(error)}`);
        }
    }

    private async clearReadNotifications(view: Notifications): Promise<void> {
        if (this.destroyed || this.productView !== view || !this.deps.notificationStore) return;
        view.setPending(true);
        try {
            await this.deps.notificationStore.clearRead();
            if (this.destroyed || this.productView !== view) return;
            view.setPending(false);
        } catch (error) {
            if (this.destroyed || this.productView !== view) return;
            view.setError(`Could not clear notifications: ${this.errorMessage(error)}`);
        }
    }

    private navigateNotification(notification: Notification): void {
        if (!notification.read) {
            void this.deps.notificationStore?.markRead(notification.id).catch(() => undefined);
        }
        const previousOwnerKey = ownerKey(this.selectedOwnerState);
        const task = notification.taskId ? this.deps.store.taskById(notification.taskId) : null;
        if (task?.status === "active") {
            this.selectedOwnerState = {
                kind: "task",
                taskId: task.id,
                projectId: task.projectId,
            };
        } else if (this.deps.store.projectById(notification.projectId)) {
            this.selectedOwnerState = { kind: "project", projectId: notification.projectId };
        }
        this.refreshRows(true, previousOwnerKey);
        this.showSessions();
        if (this.deps.onFocusSession?.(notification.sessionId)) {
            this.focusTarget = "session";
            this.updateSessionVisibility();
        }
    }

    private openGitChanges(): void {
        const store = this.deps.gitStore;
        const path = repositoryPathForOwner(this.selectedOwnerState, this.deps.store);
        const targetId = repositoryTargetIdForOwner(this.selectedOwnerState, this.deps.store);
        if (!store || !path || !targetId) {
            this.showCommandNotice(" The selected owner has no repository.");
            return;
        }
        const current = store.path === path;
        const view = new GitChanges({
            renderer: this.deps.renderer,
            status: current ? store.status : null,
            diff: current ? store.diff : null,
            onSelect: (change) => void this.loadGitDiff(view, change),
            onStage: (change) => void this.mutateGitFile(view, "stage", change),
            onUnstage: (change) => void this.mutateGitFile(view, "unstage", change),
            onStageAll: () => void this.mutateAllGit(view, "stage"),
            onUnstageAll: () => void this.mutateAllGit(view, "unstage"),
            onCommit: () => this.openGitCommit(view),
            onClose: () => this.showSessions(),
            onStateChange: () => this.updateFooter(),
        });
        this.mountProduct(view, "git-changes");
        if (view.selectedChange) void this.loadGitDiff(view, view.selectedChange);
        void store.loadStatus(path, targetId).catch((error: unknown) => {
            if (this.productView === view) {
                view.setError(`Could not load Git status: ${this.errorMessage(error)}`);
            }
        });
    }

    private async loadGitDiff(view: GitChanges, change: GitChange): Promise<void> {
        if (this.destroyed || this.productView !== view || !this.deps.gitStore) return;
        try {
            await this.deps.gitStore.loadDiff(change);
        } catch (error) {
            if (this.destroyed || this.productView !== view) return;
            view.setError(`Could not load diff: ${this.errorMessage(error)}`);
        }
    }

    private async mutateGitFile(
        view: GitChanges,
        operation: "stage" | "unstage",
        change: GitChange,
    ): Promise<void> {
        if (this.destroyed || this.productView !== view || !this.deps.gitStore) return;
        view.setPending(true);
        try {
            if (operation === "stage") await this.deps.gitStore.stage(change);
            else await this.deps.gitStore.unstage(change);
        } catch (error) {
            if (this.destroyed || this.productView !== view) return;
            view.setError(`Could not ${operation} file: ${this.errorMessage(error)}`);
        }
    }

    private async mutateAllGit(view: GitChanges, operation: "stage" | "unstage"): Promise<void> {
        if (this.destroyed || this.productView !== view || !this.deps.gitStore) return;
        const confirmed = await this.askProductConfirm(
            operation === "stage" ? "Stage all files" : "Unstage all files",
            `${operation === "stage" ? "Stage" : "Unstage"} every changed file?`,
        );
        if (!confirmed || this.destroyed || this.productView !== view) return;
        view.setPending(true);
        try {
            if (operation === "stage") await this.deps.gitStore.stage();
            else await this.deps.gitStore.unstage();
        } catch (error) {
            if (this.destroyed || this.productView !== view) return;
            view.setError(`Could not ${operation} files: ${this.errorMessage(error)}`);
        }
    }

    private openGitCommit(view: GitChanges): void {
        if (this.productView !== view || this.gitCommit) return;
        if (!this.deps.gitStore?.status?.stagedFiles.length) {
            view.setError("Stage at least one file before committing.");
            return;
        }
        const commit = new GitCommit({
            renderer: this.deps.renderer,
            onCancel: () => this.closeGitCommit(commit),
            onGenerate: () => void this.generateGitCommitMessage(commit),
            onSubmit: (message) => void this.submitGitCommit(commit, message),
            onStateChange: () => this.updateFooter(),
        });
        this.gitCommit = commit;
        this.root.add(commit.renderable);
        this.updateFooter();
        this.deps.renderer.requestRender();
    }

    private async generateGitCommitMessage(view: GitCommit): Promise<void> {
        if (this.destroyed || this.gitCommit !== view || !this.deps.gitStore) return;
        try {
            const generated = await this.deps.gitStore.generateMessage();
            if (this.destroyed || this.gitCommit !== view) return;
            view.setGenerated(generated);
        } catch (error) {
            if (this.destroyed || this.gitCommit !== view) return;
            view.setError(`Could not generate message: ${this.errorMessage(error)}`);
        }
    }

    private async submitGitCommit(view: GitCommit, message: string): Promise<void> {
        if (this.destroyed || this.gitCommit !== view || !this.deps.gitStore) return;
        try {
            await this.deps.gitStore.commit(message);
            if (this.destroyed || this.gitCommit !== view) return;
            this.closeGitCommit(view);
        } catch (error) {
            if (this.destroyed || this.gitCommit !== view) return;
            view.setError(`Could not commit: ${this.errorMessage(error)}`);
        }
    }

    private closeGitCommit(view: GitCommit): void {
        if (this.gitCommit !== view) return;
        this.gitCommit = null;
        view.destroy();
        this.updateFooter();
        this.deps.renderer.requestRender();
    }

    private openFlowProduct(): void {
        const run = this.deps.flowStore?.runFor(this.selectedOwnerState);
        if (run) this.openFlowRun();
        else this.openFlowLibrary();
    }

    private openFlowLibrary(): void {
        const store = this.deps.flowStore;
        if (!store) return;
        const flows = visibleDefinitions(store.flows, this.selectedOwnerState);
        const actions = visibleDefinitions(store.actions, this.selectedOwnerState);
        const view = new FlowLibrary({
            renderer: this.deps.renderer,
            flows,
            actions,
            onStartFlow: (flow) => this.startFlow(flow),
            onRunAction: (action) => this.runAction(action),
            onCreate: (tab) => void this.editLibraryRecord(tab, null),
            onEdit: (record, tab) => void this.editLibraryRecord(tab, record),
            onDelete: (record, tab) => void this.deleteLibraryRecord(tab, record),
            onViewRun: () => this.openFlowRun(),
            onClose: () => this.showSessions(),
            onStateChange: () => this.updateFooter(),
        });
        this.mountProduct(view, "flow-library");
    }

    private startFlow(flow: FlowDefinition): void {
        if (!this.deps.flowStore) return;
        if (flow.inputs?.length) {
            const input = new FlowInput({
                renderer: this.deps.renderer,
                inputs: flow.inputs,
                onCancel: () => this.closeFlowInput(input),
                onSubmit: (values) => {
                    this.closeFlowInput(input);
                    void this.submitFlow(flow, values);
                },
                onStateChange: () => this.updateFooter(),
            });
            this.flowInput = input;
            this.root.add(input.renderable);
            this.deps.renderer.requestRender();
            return;
        }
        void this.submitFlow(flow);
    }

    private closeFlowInput(view: FlowInput): void {
        if (this.flowInput !== view) return;
        this.flowInput = null;
        view.destroy();
        this.updateFooter();
        this.deps.renderer.requestRender();
    }

    private async submitFlow(
        flow: FlowDefinition,
        inputValues?: Record<string, string>,
    ): Promise<void> {
        const library = this.productView instanceof FlowLibrary ? this.productView : null;
        library?.setPending(true);
        const owner = this.selectedOwnerState;
        try {
            await this.deps.flowStore?.startFlow({
                ...ownerRequest(owner),
                flowId: flow.id,
                inputValues,
            });
            if (this.destroyed) return;
            this.pendingFlowOwnerKey = ownerKey(owner);
            if (library === null || this.productView === library) {
                this.showSessions();
            }
        } catch (error) {
            if (this.destroyed || (library !== null && this.productView !== library)) return;
            library?.setError(`Could not start flow: ${this.errorMessage(error)}`);
        }
    }

    private runAction(action: ActionDefinition): void {
        const library = this.productView instanceof FlowLibrary ? this.productView : null;
        library?.setPending(true);
        const run = this.deps.onRunAction
            ? this.deps.onRunAction(this.selectedOwnerState, action)
            : Promise.reject(new Error("Action runner unavailable"));
        void run.then(
            () => {
                if (this.destroyed || (library !== null && this.productView !== library)) return;
                this.showSessions();
            },
            (error: unknown) => {
                if (this.destroyed || (library !== null && this.productView !== library)) return;
                library?.setError(`Could not run action: ${this.errorMessage(error)}`);
            },
        );
    }

    private async editLibraryRecord(
        tab: LibraryTab,
        record: FlowDefinition | ActionDefinition | null,
    ): Promise<void> {
        if (!this.deps.onEditRecord) return;
        const library = this.productView instanceof FlowLibrary ? this.productView : null;
        const kind = tab === "flows" ? "flow" : "action";
        if (!(await this.confirmTerminalEditor(`${kind}.yaml`))) return;
        if (this.destroyed || (library !== null && this.productView !== library)) return;
        library?.setPending(true);
        try {
            await this.deps.onEditRecord(kind, record, this.selectedOwnerState);
            if (this.destroyed || (library !== null && this.productView !== library)) return;
            library?.setPending(false);
        } catch (error) {
            if (this.destroyed || (library !== null && this.productView !== library)) return;
            library?.setError(this.errorMessage(error));
        }
    }

    private async deleteLibraryRecord(
        tab: LibraryTab,
        record: FlowDefinition | ActionDefinition,
    ): Promise<void> {
        const library = this.productView instanceof FlowLibrary ? this.productView : null;
        const confirmed = await this.askProductConfirm("Delete record", `Delete ${record.name}?`);
        if (!confirmed || !this.deps.flowStore) return;
        if (this.destroyed || (library !== null && this.productView !== library)) return;
        library?.setPending(true);
        try {
            if (tab === "flows") await this.deps.flowStore.deleteFlow(record.id);
            else await this.deps.flowStore.deleteAction(record.id);
            if (this.destroyed || (library !== null && this.productView !== library)) return;
            library?.setPending(false);
        } catch (error) {
            if (this.destroyed || (library !== null && this.productView !== library)) return;
            library?.setError(this.errorMessage(error));
        }
    }

    private openFlowRun(): void {
        const store = this.deps.flowStore;
        const run = store?.runFor(this.selectedOwnerState);
        if (!store || !run) {
            this.openFlowLibrary();
            return;
        }
        const flow = store.flows.find((item) => item.id === run.flowId) ?? null;
        const ownerId = flowOwnerId(this.selectedOwnerState);
        const view = new FlowRun({
            renderer: this.deps.renderer,
            run,
            flow,
            actions: store.actions,
            sessionState: (id) => this.sessions.find((session) => session.id === id)?.state,
            pause: () => this.noticeOffline(store.pause(ownerId, run.flowId)),
            resume: () => this.noticeOffline(store.resume(ownerId, run.flowId)),
            stop: () => this.noticeOffline(store.stop(ownerId, run.flowId)),
            skip: () => this.noticeOffline(store.skip(ownerId, run.flowId)),
            jump: (index) => this.noticeOffline(store.jump(ownerId, run.flowId, index)),
            confirm: (message) => this.askProductConfirm("Flow control", message),
            onFocusSession: (id) => this.focusFlowSession(id),
            onLibrary: () => this.openFlowLibrary(),
            onClose: () => this.showSessions(),
            onDismiss: () => {
                store.dismissRun(this.selectedOwnerState);
                this.openFlowLibrary();
            },
            onStateChange: () => this.updateFooter(),
        });
        this.mountProduct(view, "flow-run");
    }

    private focusFlowSession(sessionId: string): void {
        if (!this.deps.onFocusSession?.(sessionId)) return;
        this.showSessions(true);
    }

    private openSchedules(): void {
        const store = this.deps.scheduleStore;
        if (!store) return;
        const view = new Schedules({
            renderer: this.deps.renderer,
            schedules: store.schedules,
            projects: this.deps.store.projects,
            schedulerEnabled: this.schedulerEnabled,
            onCreate: () => this.editSchedule(null),
            onEdit: (schedule) => this.editSchedule(schedule),
            onDelete: (schedule) => this.noticeOffline(store.delete(schedule.id)),
            onToggle: (schedule) =>
                this.noticeOffline(
                    store
                        .update({ id: schedule.id, enabled: !schedule.enabled })
                        .then(() => undefined),
                ),
            onTrigger: (schedule) => this.noticeOffline(store.trigger(schedule.id)),
            confirm: (message) => this.askProductConfirm("Schedule", message),
            onClose: () => this.showSessions(),
            onStateChange: () => this.updateFooter(),
        });
        this.mountProduct(view, "schedules");
    }

    private async editSchedule(schedule: Schedule | null): Promise<void> {
        if (!this.deps.onEditRecord) return;
        const view = this.productView;
        if (!(await this.confirmTerminalEditor("schedule.yaml"))) return;
        if (this.destroyed || this.productView !== view) return;
        await this.deps.onEditRecord("schedule", schedule, this.selectedOwnerState);
    }

    private async confirmTerminalEditor(filename: string): Promise<boolean> {
        const editor = this.deps.settingsStore?.terminalEditor();
        if (this.deps.settingsStore && !editor) {
            await this.askProductConfirm(
                "Terminal editor unavailable",
                "Taskflow could not find a terminal editor. Install Neovim, Nano, Vim, Vi, or another terminal editor, then try again.",
            );
            return false;
        }
        return this.askProductConfirm(
            "Open terminal editor",
            `Taskflow will pause and open ${filename} in ${editor?.name ?? "your terminal editor"}. Save and close the editor to return to Taskflow.`,
        );
    }

    private askProductConfirm(title: string, message: string): Promise<boolean> {
        if (this.productConfirm) return Promise.resolve(false);
        return new Promise<boolean>((resolve) => {
            const close = (value: boolean): void => {
                if (this.productConfirm?.view !== view) return;
                this.productConfirm = null;
                view.destroy();
                resolve(value);
                this.updateFooter();
                this.deps.renderer.requestRender();
            };
            const view = new Confirm({
                renderer: this.deps.renderer,
                title,
                message,
                onCancel: () => close(false),
                onConfirm: () => close(true),
                onStateChange: () => this.updateFooter(),
            });
            this.productConfirm = { view, resolve };
            this.root.add(view.renderable);
            this.deps.renderer.requestRender();
        });
    }

    private syncProductView(): void {
        if (this.destroyed) return;
        const flowStore = this.deps.flowStore;
        if (this.productView instanceof TaskDetail) {
            if (this.selectedOwnerState.kind !== "task") {
                this.showSessions();
                return;
            }
            const task = this.ownerTask(this.selectedOwnerState.taskId);
            if (!task || (this.sidebarMode === "active" && task.status !== "active")) {
                this.showSessions();
                return;
            }
            // The view's edit callbacks are bound to the task it was opened for.
            if (this.productView.taskId !== task.id) {
                this.openTaskDetail();
                return;
            }
            this.productView.update(
                task,
                this.deps.store.projectById(task.projectId),
                this.taskAttributes(task),
                this.deps.taskStore?.logsFor(task.id) ?? [],
            );
        } else if (this.productView instanceof GitChanges) {
            const path = repositoryPathForOwner(this.selectedOwnerState, this.deps.store);
            if (!path || !this.deps.gitStore) {
                this.showSessions();
                return;
            }
            if (this.deps.gitStore.path !== path) {
                this.openGitChanges();
                return;
            }
            this.productView.update(this.deps.gitStore.status, this.deps.gitStore.diff);
        } else if (this.productView instanceof Settings) {
            this.productView.update(
                this.deps.settingsStore?.settings ?? null,
                this.deps.settingsStore?.choices ?? {
                    agents: [],
                    runtimes: [],
                    shells: [],
                    editors: [],
                    models: { codex: [], opencode: [], pi: [], kimi: [], antigravity: [] },
                    systemInfo: null,
                },
                this.deps.store.projects,
            );
        } else if (this.productView instanceof Notifications) {
            this.productView.update(this.deps.notificationStore?.notifications ?? []);
        } else if (this.productView instanceof FlowLibrary && flowStore) {
            this.productView.update(
                visibleDefinitions(flowStore.flows, this.selectedOwnerState),
                visibleDefinitions(flowStore.actions, this.selectedOwnerState),
            );
        } else if (this.productView instanceof FlowRun && flowStore) {
            const run = flowStore.runFor(this.selectedOwnerState);
            if (!run) this.openFlowLibrary();
            // The view's title and controls are bound to the flow it was opened for.
            else if (this.productView.flowId !== run.flowId) this.openFlowRun();
            else this.productView.update(run);
        } else if (this.productView instanceof Schedules && this.deps.scheduleStore) {
            this.productView.update(this.deps.scheduleStore.schedules);
        }

        this.focusPendingFlowSession();
        this.deps.renderer.requestRender();
    }

    private focusPendingFlowSession(): void {
        const run = this.deps.flowStore?.runFor(this.selectedOwnerState);
        const current = run?.actions[run.currentActionIndex];
        if (
            this.pendingFlowOwnerKey === ownerKey(this.selectedOwnerState) &&
            current?.status === "running" &&
            current.sessionId &&
            this.deps.onFocusSession?.(current.sessionId)
        ) {
            this.pendingFlowOwnerKey = null;
            this.showSessions(true);
        }
    }

    private openSessionPicker(): void {
        if (this.picker || this.confirm) return;
        const owner = this.selectedOwnerState;
        const view = new SessionPicker({
            renderer: this.deps.renderer,
            onCancel: () => this.closeSessionPicker(view),
            onSubmit: (item) => this.submitSessionPicker(view, owner, item),
            onStateChange: () => this.updateFooter(),
        });
        this.picker = { view, owner };
        this.root.add(view.renderable);
        this.deps.renderer.requestRender();
        void Promise.all([
            this.deps.net.request<AgentListResponse>(MSG.AGENTS_LIST),
            this.deps.net.request<ShellListResponse>(MSG.SHELLS_LIST),
            this.deps.net.request<AppSettings>(MSG.SETTINGS_GET),
        ]).then(
            ([agents, shells, settings]) => {
                if (this.picker?.view !== view) return;
                view.setItems(buildSessionPickerItems(agents, shells, settings));
                this.deps.renderer.requestRender();
            },
            (error: unknown) => {
                if (this.picker?.view !== view) return;
                view.setError(`Could not load session choices: ${this.errorMessage(error)}`);
                this.deps.renderer.requestRender();
            },
        );
    }

    private submitSessionPicker(
        view: SessionPicker,
        owner: SessionOwner,
        item: SessionPickerItem,
    ): void {
        if (this.picker?.view !== view) return;
        view.setPending(true);
        const { cols, rows } = this.paneDimensions;
        const payload = buildSessionCreatePayload({
            owner,
            item,
            cols,
            rows,
        });
        const create = this.deps.onCreate
            ? this.deps.onCreate(owner, payload)
            : this.deps.net
                  .request<SessionCreateResponse>(MSG.SESSION_CREATE, {
                      ...payload,
                      mode: "cli",
                  })
                  .then((response) => response.sessionId);
        void create.then(
            () => this.closeSessionPicker(view),
            (error: unknown) => {
                if (this.picker?.view !== view) return;
                // The picker shows one line; the task detail has the full setup error.
                const message =
                    owner.kind === "task" &&
                    this.launchBlockedByFailedWorktree(owner.taskId, item, error)
                        ? "Worktree failed. Use t, then m for main checkout."
                        : `Could not start session: ${this.errorMessage(error)}`;
                view.setError(message);
                this.deps.renderer.requestRender();
            },
        );
    }

    private closeSessionPicker(view: SessionPicker): void {
        if (this.picker?.view !== view) return;
        this.picker = null;
        view.destroy();
        this.updateFooter();
        this.deps.renderer.requestRender();
    }

    /**
     * Formats a failure a view is about to show. Every view reports request
     * failures through here, so a request the offline guard refused also raises
     * the footer notice.
     */
    private errorMessage(error: unknown): string {
        if (error instanceof MachineOfflineError) this.showOfflineNotice();
        return cleanLabel(error instanceof Error ? error.message : String(error));
    }

    private openCloseConfirm(): void {
        if (this.confirm || this.picker) return;
        const session = this.sessions[this.activeSession];
        if (!session) return;
        const view = new Confirm({
            renderer: this.deps.renderer,
            title: "Close session",
            message: "Closing ends the session and its process.",
            onCancel: () => this.closeConfirm(view),
            onConfirm: () => this.submitClose(view, session.id),
            onStateChange: () => this.updateFooter(),
        });
        this.confirm = {
            view,
            sessionId: session.id,
            ownerKey: ownerKey(this.selectedOwnerState),
        };
        this.root.add(view.renderable);
        this.deps.renderer.requestRender();
    }

    private submitClose(view: Confirm, sessionId: string): void {
        if (this.confirm?.view !== view) return;
        const close = this.deps.onClose
            ? this.deps.onClose(sessionId)
            : this.deps.net.request(MSG.SESSION_CLOSE, { sessionId }).then(() => undefined);
        void close.catch((error: unknown) => {
            if (this.confirm?.view !== view) return;
            view.setError(`Could not close session: ${this.errorMessage(error)}`);
            this.deps.renderer.requestRender();
        });
    }

    private closeConfirm(view: Confirm): void {
        if (this.confirm?.view !== view) return;
        this.confirm = null;
        view.destroy();
        this.updateFooter();
        this.deps.renderer.requestRender();
    }

    private resumeActiveSession(): void {
        const session = this.sessions[this.activeSession];
        if (!session || !this.canResume(session) || this.resumePending.has(session.id)) return;
        this.resumePending.add(session.id);
        this.resumeErrors.delete(session.id);
        this.updateStatusNotice();
        const { cols, rows } = this.paneDimensions;
        const resume = this.deps.onResume
            ? this.deps.onResume(session.id, cols, rows)
            : this.deps.net
                  .request<SessionResumeResponse>(MSG.SESSION_RESUME, {
                      sessionId: session.id,
                      cols,
                      rows,
                  })
                  .then(() => undefined);
        void resume.catch((error: unknown) => {
            if (this.destroyed) return;
            this.resumePending.delete(session.id);
            this.resumeErrors.set(session.id, this.errorMessage(error));
            this.updateStatusNotice();
            this.deps.renderer.requestRender();
        });
    }

    private canResume(session: InjectedSession): boolean {
        return (
            session.mode !== "sdk" &&
            session.state === "interrupted" &&
            session.type !== undefined &&
            session.type !== "shell" &&
            session.type !== "editor" &&
            Boolean(session.nativeSessionId)
        );
    }

    private updateStatusNotice(): void {
        const session = this.sessions[this.activeSession];
        if (
            !session ||
            session.mode === "sdk" ||
            (session.state !== "interrupted" && session.state !== "resuming")
        ) {
            this.statusNotice.visible = false;
            this.statusNotice.content = "";
            this.updateFooter();
            return;
        }
        let text: string;
        if (session.state === "resuming" || this.resumePending.has(session.id)) {
            text = " Resuming session... q closes it.";
        } else if (this.canResume(session)) {
            text = " Interrupted. Press r to resume or q to close.";
        } else if (session.type === "shell") {
            text = " Interrupted shell sessions cannot be resumed. Press q to close.";
        } else if (!session.nativeSessionId) {
            text = " Resume unavailable: no native conversation ID. Press q to close.";
        } else {
            text = " Resume unavailable for this session. Press q to close.";
        }
        const error = this.resumeErrors.get(session.id);
        this.statusNotice.content = error
            ? ` Resume failed: ${error}. Press r to retry or q to close.`
            : text;
        this.statusNotice.visible = true;
        this.updateFooter();
    }

    private activeBridge(): SessionBridgeLike | undefined {
        return this.sessions[this.activeSession]?.bridge ?? undefined;
    }

    private currentKeyHints(): string {
        if (this.overlay) return this.overlay.keyHints;
        if (this.productConfirm) return this.productConfirm.view.keyHints;
        if (this.confirm) return this.confirm.view.keyHints;
        if (this.projectDialog) return this.projectDialog.keyHints;
        if (this.picker) return this.picker.view.keyHints;
        if (this.taskCreate) return this.taskCreate.keyHints;
        if (this.gitCommit) return this.gitCommit.keyHints;
        if (this.flowInput) return this.flowInput.keyHints;
        if (this.ownerFilter) return this.ownerFilter.keyHints;
        if (this.help) return this.help.keyHints;
        if (this.mainView !== "sessions" && this.productView) {
            return this.productView.keyHints;
        }
        if (this.focusTarget === "session") {
            return " Ctrl+Esc or Esc Esc  App controls";
        }

        const hints: string[] = [];
        const hint = (command: UiCommandKind, label?: string): void => {
            if (this.canRun(command)) hints.push(commandHint(command, label));
        };
        hint("move");
        hint("filter", this.ownerFilterValue ? `Filter: ${this.ownerFilterValue}` : undefined);
        if (this.sidebarMode === "archive") {
            if (this.selectedArchivedTask()) {
                hint("open", "Detail");
                hint("task-unarchive");
                hint("task-delete");
            }
            hint("archive-toggle", "Active tasks");
            hint("zoom");
            if (this.deps.onSwitchMachine) hint("machines");
            if (this.deps.onQuit) hint("quit");
            hint("help");
            return ` ${hints.join("  ")}`;
        }
        const session = this.sessions[this.activeSession];
        if (session?.bridge) hint("open", "Focus");
        else if (!session && this.selectedOwnerState.kind === "task") hint("open", "Detail");
        if (this.sessions.length > 1) hint("select-tab");
        hint("create");
        if (this.selectedOwnerState.kind === "task") hint("task-detail");
        if (
            this.selectedOwnerState.kind === "project" ||
            (this.selectedOwnerState.kind === "task" &&
                !this.deps.store.taskById(this.selectedOwnerState.taskId)?.parentId)
        ) {
            hint("task-create");
        }
        if (this.deps.archiveStore) hint("archive-toggle");
        if (this.deps.projectStore) {
            hint("project-add");
            if (this.selectedOwnerState.kind === "project") {
                hint("project-remove");
                hint("project-move-down");
                hint("project-move-up");
                hint("project-links");
            }
        }
        if (session) hint("close");
        if (session && this.canResume(session) && !this.resumePending.has(session.id)) {
            hint("resume");
        }
        if (this.deps.flowStore) hint("flows");
        if (this.deps.scheduleStore) hint("schedules");
        if (repositoryPathForOwner(this.selectedOwnerState, this.deps.store)) hint("git");
        if (this.deps.settingsStore) hint("settings");
        if (this.deps.notificationStore) {
            const unread = this.deps.notificationStore.unreadCount;
            hint("notifications", `Notifications${unread > 0 ? ` (${String(unread)})` : ""}`);
        }
        hint("zoom");
        if (this.deps.onSwitchMachine) hint("machines");
        if (this.deps.onQuit) hint("quit");
        hint("help");
        return ` ${hints.join("  ")}`;
    }

    private updateFooter(): void {
        if (this.destroyed || this.footer.isDestroyed) return;
        const notices: string[] = [];
        if (this.offlineNotice) notices.push(`${this.machineName()} is offline.`);
        if (this.localOnlyNotice) notices.push("Only available on this machine.");
        const hints = this.currentKeyHints();
        this.footer.content = notices.length > 0 ? ` ${notices.join(" ")} ${hints}` : hints;
    }

    private updateFocus(): void {
        for (const session of this.sessions) session.bridge?.blur();
        if (this.focusTarget === "session" && !this.activeBridge()) {
            this.focusTarget = "ui";
        }
        if (this.focusTarget === "session") this.activeBridge()?.focus();
        else this.deps.renderer.setCursorPosition(0, 0, false);
        this.updateFooter();
    }

    private updateSessionVisibility(): void {
        const { paneWidth, paneHeight } = this.paneSize();
        for (const [index, session] of this.sessions.entries()) {
            session.bridge?.setActive(
                this.help === null && this.mainView === "sessions" && index === this.activeSession,
                paneWidth,
                paneHeight,
            );
        }
        const active = this.sessions[this.activeSession];
        const showSdk =
            this.help === null && this.mainView === "sessions" && active?.mode === "sdk";
        if (showSdk && active) {
            const agent =
                active.type && isAgentType(active.type)
                    ? AGENT_DISPLAY_NAMES[active.type]
                    : (active.type ?? "agent");
            const stateTag =
                active.state === "interrupted"
                    ? " [interrupted]"
                    : active.state === "resuming"
                      ? " [resuming]"
                      : "";
            this.sdkState.content = `SDK session (${agent})${stateTag} — managed from Mobile Companion. Press q to close.`;
            this.sdkState.visible = true;
        } else {
            this.sdkState.visible = false;
            this.sdkState.content = "";
        }
        this.updateFocus();
    }

    private paneSize(): { paneWidth: number; paneHeight: number } {
        const sidebarWidth = this.zoomed
            ? 0
            : Math.min(this.sidebarColumns, Math.floor(this.deps.renderer.terminalWidth / 3));
        return {
            paneWidth: Math.max(1, this.deps.renderer.terminalWidth - sidebarWidth - 2),
            paneHeight: Math.max(1, this.deps.renderer.terminalHeight - 4),
        };
    }

    private applyLayout(): void {
        const sidebarWidth = this.zoomed
            ? 0
            : Math.min(this.sidebarColumns, Math.floor(this.deps.renderer.terminalWidth / 3));
        this.sidebar.width = sidebarWidth;
        this.sidebar.visible = sidebarWidth > 0;
        this.keepSelectionVisible();
        this.updateSessionVisibility();
        this.deps.renderer.requestRender();
    }

    private keepSelectionVisible(): void {
        const height = Math.max(1, this.deps.renderer.terminalHeight - 3);
        const maxStart = Math.max(0, this.rows.length - height);
        const start = Math.min(maxStart, Math.max(0, this.selected - height + 1));
        this.sidebarRowsBox.translateY = -start;
    }

    get focus(): FocusTarget {
        return this.focusTarget;
    }

    get selectedIndex(): number {
        return this.selected;
    }

    get selectedOwner(): SessionOwner {
        return this.selectedOwnerState;
    }

    selectOwner(owner: SessionOwner): void {
        if (this.destroyed) return;
        const previousOwnerKey = ownerKey(this.selectedOwnerState);
        this.selectedOwnerState = owner;
        this.refreshRows(true, previousOwnerKey);
    }

    get selectedSessions(): readonly SessionRef[] {
        return this.ownerSessions(this.selectedOwnerState);
    }

    setSessions(sessions: readonly InjectedSession[], activeId: string | null = null): void {
        if (this.destroyed) return;
        const previous = this.sessions;
        const previousActiveId = previous[this.activeSession]?.id ?? null;
        const previousActiveIndex = this.activeSession;
        const nextIds = new Set(sessions.map((session) => session.id));
        for (const session of previous) {
            if (
                !nextIds.has(session.id) &&
                session.bridge &&
                session.bridge.renderable.parent === this.pane
            ) {
                this.pane.remove(session.bridge.renderable);
            }
        }
        if (this.emptyState.parent === this.pane) this.pane.remove(this.emptyState);
        this.sessions = [...sessions];
        for (const session of this.sessions) {
            if (session.state !== "resuming") this.resumePending.delete(session.id);
            if (session.state === "live" || session.state === undefined) {
                this.resumeErrors.delete(session.id);
            }
        }
        const confirm = this.confirm;
        if (confirm && !this.sessions.some((session) => session.id === confirm.sessionId)) {
            this.closeConfirm(confirm.view);
        }
        for (const session of this.sessions) {
            if (session.bridge) {
                const bridge = session.bridge;
                bridge.renderable.onTerminalFocus = () => this.onTerminalRenderableFocus(bridge);
                if (bridge.renderable.parent !== this.pane) this.pane.add(bridge.renderable);
            }
        }
        if (this.sessions.length === 0) {
            this.activeSession = 0;
            this.focusTarget = "ui";
            this.pane.add(this.emptyState);
        } else {
            const requested = activeId ?? previousActiveId;
            const requestedIndex = requested
                ? this.sessions.findIndex((session) => session.id === requested)
                : -1;
            this.activeSession =
                requestedIndex >= 0
                    ? requestedIndex
                    : Math.min(previousActiveIndex, this.sessions.length - 1);
        }
        this.rebuildTabs();
        this.updateSessionVisibility();
        this.updateStatusNotice();
        this.deps.renderer.requestRender();
    }

    get isZoomed(): boolean {
        return this.zoomed;
    }

    get paneDimensions(): { cols: number; rows: number } {
        const { paneWidth, paneHeight } = this.paneSize();
        return { cols: paneWidth, rows: paneHeight };
    }

    blurForEditor(): void {
        for (const session of this.sessions) session.bridge?.blur();
        this.deps.renderer.setCursorPosition(0, 0, false);
    }

    restoreAfterEditor(): void {
        this.updateFocus();
        this.deps.renderer.requestRender();
    }

    destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        if (this.escapeTimer !== null) clearTimeout(this.escapeTimer);
        this.keyRouter.clear();
        this.overlay = null;
        this.picker?.view.destroy();
        this.picker = null;
        this.taskCreate?.destroy();
        this.taskCreate = null;
        this.gitCommit?.destroy();
        this.gitCommit = null;
        this.confirm?.view.destroy();
        this.confirm = null;
        this.projectDialog?.destroy();
        this.projectDialog = null;
        this.flowInput?.destroy();
        this.flowInput = null;
        this.ownerFilter?.destroy();
        this.ownerFilter = null;
        this.help?.destroy();
        this.help = null;
        this.helpPreviousFocus = null;
        this.productView?.destroy();
        this.productView = null;
        if (this.productConfirm) {
            const pending = this.productConfirm;
            this.productConfirm = null;
            pending.view.destroy();
            pending.resolve(false);
        }
        for (const dispose of this.disposers) dispose();
        this.disposers.length = 0;
        for (const session of this.sessions) session.bridge?.destroy();
        if (!this.emptyState.isDestroyed) this.emptyState.destroy();
        if (!this.sdkState.isDestroyed) this.sdkState.destroy();
        if (!this.statusNotice.isDestroyed) this.statusNotice.destroy();
        this.root.destroyRecursively();
    }
}

export { OpenTuiApp, buildRows, cleanLabel };
export type {
    InjectedSession,
    KeyOverlay,
    MachineStatus,
    OpenTuiAppDeps,
    OverlayHandle,
    SessionBridgeLike,
    StoreLike,
};
