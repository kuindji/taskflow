import { useMemo, useState } from "react";
import type { Project, SessionRef, SessionStatus, Task } from "@taskflow/shared";
import type { SdkTransport } from "@taskflow/session-ui";
import type { MobileConnectionStatus } from "../lib/mobile-client";
import { getWorktreeState } from "@taskflow/shared";
import { useMobileStore } from "../store/mobile-store";
import { NewTaskSheet } from "../components/NewTaskSheet";

export interface HomeScreenProps {
    transport: SdkTransport;
    connectionStatus: MobileConnectionStatus;
    onOpenTask: (taskId: string, sessionId?: string) => void;
    onOpenProject: (projectId: string, sessionId?: string) => void;
    onSignOut: () => void;
}

function summarizeSessions(
    sessions: readonly SessionRef[],
    statuses: Record<string, SessionStatus>,
    pendingCounts: Record<string, number>,
): {
    sdkCount: number;
    pendingApprovals: number;
    aggregateStatus: SessionStatus | null;
} {
    let sdkCount = 0;
    let pendingApprovals = 0;
    let hasAttention = false;
    let hasWorking = false;
    let hasInit = false;

    for (const session of sessions) {
        if (session.state === "interrupted") continue;
        if (session.mode === "sdk") {
            sdkCount += 1;
        }
        const count = pendingCounts[session.id] ?? 0;
        if (count > 0) {
            pendingApprovals += count;
            hasAttention = true;
        }
        const st = statuses[session.id];
        if (st === "attention") hasAttention = true;
        else if (st === "working") hasWorking = true;
        else if (st === "initializing") hasInit = true;
    }

    const aggregateStatus: SessionStatus | null = hasAttention
        ? "attention"
        : hasWorking
          ? "working"
          : hasInit
            ? "initializing"
            : null;

    return { sdkCount, pendingApprovals, aggregateStatus };
}

function statusDotClass(status: SessionStatus | null): string {
    switch (status) {
        case "attention":
            return "bg-warning";
        case "working":
            return "bg-accent animate-pulse";
        case "initializing":
            return "bg-muted-foreground animate-pulse";
        default:
            return "bg-muted-foreground/35";
    }
}

function connectionPill(status: MobileConnectionStatus): { label: string; dotClass: string } {
    switch (status) {
        case "connected":
            return { label: "Connected", dotClass: "bg-success" };
        case "reconnecting":
            return { label: "Reconnecting…", dotClass: "bg-warning animate-pulse" };
        case "connecting":
            return { label: "Connecting…", dotClass: "bg-accent animate-pulse" };
        case "unauthorized":
            return { label: "Signed out", dotClass: "bg-destructive" };
    }
}

export function HomeScreen({
    transport,
    connectionStatus,
    onOpenTask,
    onOpenProject,
    onSignOut,
}: HomeScreenProps) {
    const projects = useMobileStore((s) => s.projects);
    const tasks = useMobileStore((s) => s.tasks);
    const agents = useMobileStore((s) => s.agents);
    const settings = useMobileStore((s) => s.settings);
    const sessionStatuses = useMobileStore((s) => s.sessionStatuses);
    const pendingCountsBySession = useMobileStore((s) => s.pendingCountsBySession);
    const loading = useMobileStore((s) => s.loading);
    const initialLoaded = useMobileStore((s) => s.initialLoaded);
    const loadError = useMobileStore((s) => s.loadError);
    const loadInitialData = useMobileStore((s) => s.loadInitialData);

    const [searchQuery, setSearchQuery] = useState("");
    const [newTaskOpen, setNewTaskOpen] = useState(false);
    const [menuOpen, setMenuOpen] = useState(false);

    const normalizedQuery = searchQuery.trim().toLowerCase();

    const { pinnedTasks, groupedProjects } = useMemo(() => {
        const activeTasks = tasks.filter((task) => task.status === "active");
        const projectMap = new Map(projects.map((p) => [p.id, p]));

        const matchesTask = (task: Task): boolean => {
            if (!normalizedQuery) return true;
            const projectName = projectMap.get(task.projectId)?.name ?? "";
            return (
                task.title.toLowerCase().includes(normalizedQuery) ||
                task.description.toLowerCase().includes(normalizedQuery) ||
                (task.worktree.branch ?? "").toLowerCase().includes(normalizedQuery) ||
                projectName.toLowerCase().includes(normalizedQuery)
            );
        };

        const filteredTasks = activeTasks.filter(matchesTask);
        const pinned = filteredTasks.filter((task) => task.pinned);
        const unpinnedByProject = new Map<string, Task[]>();

        for (const task of filteredTasks) {
            if (task.pinned) continue;
            const list = unpinnedByProject.get(task.projectId) ?? [];
            list.push(task);
            unpinnedByProject.set(task.projectId, list);
        }

        const groups: Array<{ project: Project; tasks: Task[] }> = [];
        for (const project of projects) {
            const projTasks = unpinnedByProject.get(project.id) ?? [];
            const projectMatches =
                !normalizedQuery || project.name.toLowerCase().includes(normalizedQuery);
            if (project.hidden && projTasks.length === 0) continue;
            if (!projectMatches && projTasks.length === 0) continue;
            groups.push({ project, tasks: projTasks });
        }

        return { pinnedTasks: pinned, groupedProjects: groups };
    }, [projects, tasks, normalizedQuery]);

    const pill = connectionPill(connectionStatus);

    const renderTaskCard = (task: Task, showProjectName?: string) => {
        const summary = summarizeSessions(task.sessions, sessionStatuses, pendingCountsBySession);
        const wtState = getWorktreeState(task.worktree);
        const label = task.title.trim() || task.description.trim() || "Untitled task";

        return (
            <button
                key={task.id}
                type="button"
                onClick={() => onOpenTask(task.id)}
                className="border-border bg-card hover:bg-secondary/60 active:bg-secondary/80 flex w-full flex-col gap-2 rounded-2xl border p-3.5 text-left transition-colors">
                <div className="flex items-start justify-between gap-2.5">
                    <div className="flex min-w-0 items-center gap-2">
                        <span
                            aria-hidden="true"
                            className={`h-2.5 w-2.5 shrink-0 rounded-full ${statusDotClass(summary.aggregateStatus)}`}
                        />
                        <span className="text-foreground truncate text-sm font-semibold">
                            {label}
                        </span>
                    </div>
                    {summary.pendingApprovals > 0 ? (
                        <span className="border-warning/40 bg-warning/15 text-warning shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-semibold">
                            {summary.pendingApprovals}{" "}
                            {summary.pendingApprovals === 1 ? "approval" : "approvals"}
                        </span>
                    ) : null}
                </div>

                {task.title.trim() && task.description.trim() ? (
                    <p className="text-muted-foreground line-clamp-2 text-xs leading-relaxed">
                        {task.description}
                    </p>
                ) : null}

                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    {showProjectName ? (
                        <span className="bg-secondary text-secondary-foreground rounded-md px-2 py-0.5 font-medium">
                            {showProjectName}
                        </span>
                    ) : null}
                    {task.worktree.branch ? (
                        <span className="border-border bg-background text-secondary-foreground max-w-[180px] truncate rounded-md border px-2 py-0.5 font-mono">
                            {task.worktree.branch}
                        </span>
                    ) : null}
                    {summary.sdkCount > 0 ? (
                        <span className="bg-accent/15 text-accent rounded-md px-2 py-0.5 font-medium">
                            {summary.sdkCount} SDK {summary.sdkCount === 1 ? "session" : "sessions"}
                        </span>
                    ) : null}
                    {wtState === "pending" ? (
                        <span className="bg-info/15 text-info rounded-md px-2 py-0.5 font-medium">
                            Preparing worktree…
                        </span>
                    ) : null}
                    {wtState === "failed" ? (
                        <span className="bg-destructive/15 text-destructive rounded-md px-2 py-0.5 font-medium">
                            Worktree failed
                        </span>
                    ) : null}
                </div>
            </button>
        );
    };

    const projectNameById = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects]);

    return (
        <div className="bg-background text-foreground flex h-dvh min-h-0 flex-col">
            <header className="border-border/80 bg-background/95 safe-top sticky top-0 z-20 border-b backdrop-blur">
                <div className="flex items-center justify-between gap-2 px-4 py-3">
                    <div className="flex min-w-0 items-center gap-2.5">
                        <div
                            aria-hidden="true"
                            className="border-border bg-card flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                                <path
                                    d="M1.59 13.57C2.3 12.1 3.5 10.6 4.8 10.32C6.2 10.05 7.4 13.0 9.93 17.16C11.9 14.5 14.8 11.1 18.22 8.73C19.8 7.6 21.4 6.5 22.33 5.94"
                                    stroke="#F4F1EA"
                                    strokeWidth="2.3"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                />
                            </svg>
                        </div>
                        <span className="text-foreground truncate text-base font-semibold tracking-tight">
                            Taskflow
                        </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                        <span
                            data-testid="connection-pill"
                            className="border-border bg-card text-secondary-foreground inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium">
                            <span
                                aria-hidden="true"
                                className={`h-2 w-2 rounded-full ${pill.dotClass}`}
                            />
                            {pill.label}
                        </span>

                        <div className="relative">
                            <button
                                type="button"
                                aria-label="Account menu"
                                aria-expanded={menuOpen}
                                onClick={() => setMenuOpen((prev) => !prev)}
                                className="border-border bg-card text-foreground inline-flex h-9 w-9 items-center justify-center rounded-xl border text-base">
                                ⋯
                            </button>
                            {menuOpen ? (
                                <div className="border-border bg-popover text-popover-foreground absolute right-0 mt-2 w-48 rounded-xl border p-1.5 shadow-xl">
                                    <button
                                        type="button"
                                        disabled={loading || connectionStatus !== "connected"}
                                        onClick={() => {
                                            setMenuOpen(false);
                                            void loadInitialData(transport);
                                        }}
                                        className="hover:bg-secondary flex min-h-[40px] w-full items-center rounded-lg px-3 text-left text-sm disabled:opacity-50">
                                        Refresh Workspace
                                    </button>
                                    <a
                                        href="/mobile/THIRD_PARTY_LICENSES.txt"
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        onClick={() => setMenuOpen(false)}
                                        className="hover:bg-secondary flex min-h-[40px] items-center rounded-lg px-3 text-sm">
                                        Licenses
                                    </a>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setMenuOpen(false);
                                            onSignOut();
                                        }}
                                        className="text-destructive hover:bg-destructive/10 flex min-h-[40px] w-full items-center rounded-lg px-3 text-left text-sm font-medium">
                                        Sign Out
                                    </button>
                                </div>
                            ) : null}
                        </div>
                    </div>
                </div>

                <div className="flex items-center gap-2 px-4 pb-3">
                    <div className="relative flex-1">
                        <input
                            type="search"
                            value={searchQuery}
                            onChange={(event) => setSearchQuery(event.target.value)}
                            placeholder="Search tasks or projects…"
                            aria-label="Search tasks or projects"
                            className="border-border bg-card text-foreground placeholder:text-muted-foreground min-h-[44px] w-full rounded-xl border px-3.5 py-2 text-base"
                        />
                    </div>
                    <button
                        type="button"
                        onClick={() => setNewTaskOpen(true)}
                        disabled={projects.length === 0}
                        className="bg-accent text-accent-foreground hover:bg-accent/90 min-h-[44px] shrink-0 rounded-xl px-3.5 py-2 text-sm font-semibold disabled:opacity-50">
                        + New Task
                    </button>
                </div>
            </header>

            <main className="safe-pb-4 min-h-0 flex-1 overflow-y-auto px-4 pt-3">
                {loadError ? (
                    <div
                        role="alert"
                        className="border-destructive/40 bg-destructive/10 text-destructive mb-4 flex items-center justify-between gap-2 rounded-xl border px-3.5 py-3 text-xs">
                        <span className="min-w-0 break-words">{loadError}</span>
                        <button
                            type="button"
                            onClick={() => void loadInitialData(transport)}
                            className="shrink-0 font-semibold underline">
                            Retry
                        </button>
                    </div>
                ) : null}

                {loading && !initialLoaded ? (
                    <div className="text-muted-foreground py-12 text-center text-sm">
                        Loading projects and tasks…
                    </div>
                ) : (
                    <div className="flex flex-col gap-5 pb-4">
                        {pinnedTasks.length > 0 ? (
                            <section className="flex flex-col gap-2">
                                <h2 className="text-muted-foreground px-1 text-xs font-semibold tracking-wider uppercase">
                                    Pinned
                                </h2>
                                <div className="flex flex-col gap-2">
                                    {pinnedTasks.map((task) =>
                                        renderTaskCard(task, projectNameById.get(task.projectId)),
                                    )}
                                </div>
                            </section>
                        ) : null}

                        {groupedProjects.length === 0 ? (
                            <div className="border-border bg-card text-muted-foreground rounded-2xl border p-6 text-center text-sm">
                                {normalizedQuery
                                    ? "No matching tasks or projects."
                                    : "No projects configured in Taskflow desktop yet."}
                            </div>
                        ) : (
                            groupedProjects.map(({ project, tasks: projTasks }) => {
                                const projSummary = summarizeSessions(
                                    project.sessions,
                                    sessionStatuses,
                                    pendingCountsBySession,
                                );
                                return (
                                    <section key={project.id} className="flex flex-col gap-2">
                                        <div className="flex items-center justify-between gap-2 px-1">
                                            <button
                                                type="button"
                                                onClick={() => onOpenProject(project.id)}
                                                className="flex min-w-0 items-center gap-2 text-left">
                                                <h2 className="text-secondary-foreground truncate text-xs font-semibold tracking-wider uppercase">
                                                    {project.name}
                                                </h2>
                                                {projSummary.sdkCount > 0 ? (
                                                    <span className="bg-accent/15 text-accent rounded-full px-1.5 py-0.5 text-[10px] font-medium">
                                                        {projSummary.sdkCount}
                                                    </span>
                                                ) : null}
                                            </button>
                                            <span className="text-muted-foreground text-xs">
                                                {projTasks.length}
                                            </span>
                                        </div>

                                        {projTasks.length > 0 ? (
                                            <div className="flex flex-col gap-2">
                                                {projTasks.map((task) => renderTaskCard(task))}
                                            </div>
                                        ) : (
                                            <button
                                                type="button"
                                                onClick={() => onOpenProject(project.id)}
                                                className="border-border/70 bg-card/50 text-muted-foreground hover:bg-card flex min-h-[44px] items-center justify-between rounded-xl border border-dashed px-3.5 py-2.5 text-xs">
                                                <span>Open project workspace</span>
                                                <span>→</span>
                                            </button>
                                        )}
                                    </section>
                                );
                            })
                        )}

                        <footer className="text-muted-foreground flex items-center justify-between border-t border-white/5 pt-4 text-xs">
                            <a
                                href="/mobile/THIRD_PARTY_LICENSES.txt"
                                target="_blank"
                                rel="noopener noreferrer"
                                className="hover:text-foreground underline-offset-2 hover:underline">
                                Open-source licenses
                            </a>
                            <button
                                type="button"
                                onClick={onSignOut}
                                className="text-destructive/90 hover:text-destructive font-medium">
                                Sign Out
                            </button>
                        </footer>
                    </div>
                )}
            </main>

            <NewTaskSheet
                open={newTaskOpen}
                onClose={() => setNewTaskOpen(false)}
                transport={transport}
                projects={projects}
                agents={agents}
                settings={settings}
                onTaskOpened={onOpenTask}
            />
        </div>
    );
}
