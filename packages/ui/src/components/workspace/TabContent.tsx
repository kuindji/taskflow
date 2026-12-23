import { Activity } from "react";
import { useClosedChatStore } from "@/stores/closed-chat-store";
import type { Tab } from "@/stores/session-store";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { TerminalPane } from "@/components/panes/TerminalPane";
import { EditorPane } from "@/components/panes/EditorPane";
import { ChangesPane } from "@/components/panes/ChangesPane";
import { HistoryPane } from "@/components/panes/HistoryPane";
import { BrowserPane } from "@/components/panes/BrowserPane";
import { SimPane } from "@/components/panes/SimPane";
import { MarkdownPane } from "@/components/panes/MarkdownPane";
import { SdkSessionPane } from "./SdkSessionPane";
import { requestCloseTab } from "./close-tab";
import { useActiveWorkspace } from "@/hooks/useActiveWorkspace";
import { changeTargetId, clearChangesFocus, useChangesFocusRequest } from "@/stores/diff-store";
import { baseWorkspaceKey } from "@/stores/session-helpers";
import { cn } from "@/lib/utils";
import { useDroppable } from "@dnd-kit/core";

interface TabContentProps {
    tabs: Tab[];
    activeTabId: string;
    workspaceKey: string;
    /** Whether this is the active split pane (always true when not split). */
    paneFocused: boolean;
}

/** Tab types that stay mounted when inactive (never display:none) */
function isAlwaysMounted(tab: Tab): boolean {
    if (tab.sessionMode === "sdk") return false;
    if (tab.type === "editor" && tab.sessionId) return true;
    return (
        tab.type === "claude" ||
        tab.type === "codex" ||
        tab.type === "opencode" ||
        tab.type === "pi" ||
        tab.type === "kimi" ||
        tab.type === "antigravity" ||
        tab.type === "shell" ||
        tab.type === "browser" ||
        tab.type === "sim" ||
        tab.type === "markdown"
    );
}

/**
 * A chat being restored is in the records as interrupted until its agent runs.
 * One whose conversation can't be continued already is what it will be.
 */
function shownState(tab: Tab, restoring: boolean): Tab["sessionState"] {
    if (tab.sessionState !== "interrupted" || tab.restoreError) return tab.sessionState;
    return restoring ? "resuming" : "interrupted";
}

function TabContent({ tabs, activeTabId, workspaceKey, paneFocused }: TabContentProps) {
    const workspace = useActiveWorkspace();
    const { setNodeRef: setDropRef } = useDroppable({
        id: `pane-drop:${workspaceKey}`,
    });
    const focusKey = baseWorkspaceKey(workspaceKey);
    const changesFocusRequest = useChangesFocusRequest(focusKey);
    const restoreRows = useClosedChatStore((s) => s.rows);

    if (tabs.length === 0) {
        return (
            <div
                ref={setDropRef}
                className="flex min-h-0 min-w-0 flex-1 overflow-hidden rounded-md">
                <div className="text-muted-foreground flex flex-1 items-center justify-center">
                    No active tab. Create a session with + or drag a tab here
                </div>
            </div>
        );
    }

    return (
        <div
            ref={setDropRef}
            className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden rounded-md">
            {tabs.map((tab) => {
                const isActive = tab.id === activeTabId;
                const sessionState = shownState(
                    tab,
                    Boolean(tab.sessionId && restoreRows[tab.sessionId]?.busy),
                );

                let pane: React.ReactNode;
                let label: string;

                if (tab.sessionMode === "sdk") {
                    if (!isActive) return null;
                    label = `${tab.label} (SDK)`;
                    const sessionRef = (
                        workspace.task?.sessions ?? workspace.project?.sessions
                    )?.find((session) => session.id === tab.sessionId);
                    const sessionAccount =
                        sessionRef?.agentOptions?.type === "claude" ||
                        sessionRef?.agentOptions?.type === "codex"
                            ? sessionRef.agentOptions.account
                            : undefined;
                    pane = tab.sessionId ? (
                        <SdkSessionPane
                            tab={{ ...tab, sessionState }}
                            sessionId={tab.sessionId}
                            workspaceKey={workspaceKey}
                            workingDir={workspace.workingDir}
                            projectId={workspace.task?.projectId ?? workspace.project?.id}
                            account={sessionAccount}
                            paneFocused={paneFocused}
                            onClose={() => requestCloseTab(workspaceKey, tab)}
                        />
                    ) : (
                        <div className="text-muted-foreground p-3">Session not found</div>
                    );
                } else {
                    switch (tab.type) {
                        case "claude":
                        case "codex":
                        case "opencode":
                        case "pi":
                        case "kimi":
                        case "antigravity":
                        case "shell":
                            label = `${tab.type} terminal`;
                            pane = tab.sessionId ? (
                                <TerminalPane
                                    taskId={workspace.task?.id}
                                    projectId={workspace.task ? undefined : workspace.project?.id}
                                    master={workspace.scope === "master" ? true : undefined}
                                    sessionId={tab.sessionId}
                                    sessionType={tab.type}
                                    sessionState={sessionState}
                                    resumeAvailable={tab.resumeAvailable}
                                    visible={isActive}
                                    paneFocused={paneFocused}
                                    onClose={() => requestCloseTab(workspaceKey, tab)}
                                />
                            ) : (
                                <div className="text-muted-foreground p-3">Session not found</div>
                            );
                            break;

                        case "editor":
                            label = tab.filePath?.split("/").pop() ?? "Editor";
                            if (tab.sessionId) {
                                // CLI editor running in terminal
                                pane = (
                                    <TerminalPane
                                        taskId={workspace.task?.id}
                                        projectId={
                                            workspace.task ? undefined : workspace.project?.id
                                        }
                                        master={workspace.scope === "master" ? true : undefined}
                                        sessionId={tab.sessionId}
                                        sessionType={tab.type}
                                        sessionState={sessionState}
                                        resumeAvailable={tab.resumeAvailable}
                                        visible={isActive}
                                        paneFocused={paneFocused}
                                        onClose={() => requestCloseTab(workspaceKey, tab)}
                                    />
                                );
                                break;
                            }
                            // Monaco editor (no sessionId)
                            if (!isActive) return null;
                            pane = tab.filePath ? (
                                <EditorPane filePath={tab.filePath} />
                            ) : (
                                <div className="text-muted-foreground p-3">No file specified</div>
                            );
                            break;

                        case "changes":
                            label = "Changes";
                            if (!isActive) return null;
                            pane = workspace.workingDir ? (
                                <ChangesPane
                                    repoPath={workspace.workingDir}
                                    changeTarget={changeTargetId(workspace.task, workspace.project)}
                                    focusRequest={changesFocusRequest}
                                    onFocusHandled={(seq) => clearChangesFocus(focusKey, seq)}
                                />
                            ) : (
                                <div className="text-muted-foreground p-3">
                                    Repository not available
                                </div>
                            );
                            break;

                        case "history":
                            label = "History";
                            if (!isActive) return null;
                            pane = workspace.workingDir ? (
                                <HistoryPane
                                    repoPath={workspace.workingDir}
                                    changeTarget={changeTargetId(workspace.task, workspace.project)}
                                />
                            ) : (
                                <div className="text-muted-foreground p-3">
                                    Repository not available
                                </div>
                            );
                            break;

                        // Markdown tabs stay mounted off-screen (never display:none):
                        // the preview's scrollTop is only preserved while the scroll
                        // container keeps its layout box.
                        case "markdown":
                            label = tab.filePath?.split("/").pop() ?? "Preview";
                            pane = tab.filePath ? (
                                <MarkdownPane
                                    filePath={tab.filePath}
                                    mode={tab.mode ?? "preview"}
                                    tabId={tab.id}
                                    workspaceKey={workspaceKey}
                                />
                            ) : (
                                <div className="text-muted-foreground p-3">No file specified</div>
                            );
                            break;

                        case "browser":
                            label = "Browser";
                            pane = (
                                <BrowserPane
                                    initialUrl={tab.url ?? "about:blank"}
                                    tabId={tab.id}
                                    browserTabId={tab.browserTabId}
                                    workspaceKey={workspaceKey}
                                />
                            );
                            break;

                        case "sim":
                            label = tab.label || "Simulator";
                            pane = (
                                <SimPane
                                    simTabId={tab.simTabId}
                                    backendId={tab.simBackendId}
                                    workspaceKey={workspaceKey}
                                    visible={isActive}
                                />
                            );
                            break;

                        default:
                            return null;
                    }
                }

                // Always-mounted tabs (terminals, browser) use absolute positioning
                // with offscreen placement instead of visibility:hidden. Moving inactive
                // tabs to left:-9999em lets xterm.js's internal IntersectionObserver
                // correctly detect the terminal as not visible and pause rendering.
                // Keep width fixed instead of using inset-0 while hidden, otherwise
                // left:-9999em plus right:0 creates an enormous layer that can still
                // paint over the visible pane.
                // When brought back (left:0), the ResizeObserver fires naturally and
                // xterm resumes without stale viewport state.
                if (isAlwaysMounted(tab)) {
                    // Browser tabs use React <Activity> to hide via display:none,
                    // preserving webview DOM and page state across tab switches.
                    // Terminal tabs use off-screen positioning so xterm.js's
                    // IntersectionObserver correctly detects visibility.
                    if (tab.type === "browser" || tab.type === "sim") {
                        return (
                            <ErrorBoundary key={tab.id} fallbackLabel={label}>
                                <Activity mode={isActive ? "visible" : "hidden"}>
                                    <div className="absolute inset-0 z-10 flex">{pane}</div>
                                </Activity>
                            </ErrorBoundary>
                        );
                    }

                    return (
                        <ErrorBoundary key={tab.id} fallbackLabel={label}>
                            <div
                                className={cn(
                                    "absolute top-0 bottom-0 flex w-full",
                                    isActive
                                        ? "left-0 z-10"
                                        : "pointer-events-none -left-[9999em] z-0",
                                )}>
                                {pane}
                            </div>
                        </ErrorBoundary>
                    );
                }

                // Unmount-on-hide tabs (editor, changes) use normal flex layout
                return (
                    <ErrorBoundary key={tab.id} fallbackLabel={label}>
                        <div className="flex min-h-0 min-w-0 flex-1">{pane}</div>
                    </ErrorBoundary>
                );
            })}
        </div>
    );
}

export { TabContent };
