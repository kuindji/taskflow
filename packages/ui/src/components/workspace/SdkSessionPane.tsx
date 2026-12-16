import { useCallback, useMemo, useState } from "react";
import { supportsSdkMode } from "@taskflow/shared";
import { SdkSessionView, type SdkSessionHostCallbacks } from "@taskflow/session-ui";
import type { Tab } from "@/stores/session-store";
import { useSessionStore } from "@/stores/session-store";
import { focusChangesFile } from "@/stores/diff-store";
import { baseWorkspaceKey } from "@/stores/session-helpers";
import { useWorkspaceBackend } from "@/hooks/useWorkspaceBackend";
import { createDesktopSdkTransport } from "@/lib/sdk-transport";
import { openFileInApp } from "@/lib/open-file";
import { isAbsolutePath, relativeTo, resolveWithin, type PathFlavour } from "@/lib/path-flavour";
import { backendPathFlavour } from "@/components/panes/terminal/terminal-links";
import { Button } from "@/components/ui/button";
import { openSingletonTab } from "./open-singleton-tab";

interface SdkSessionPaneProps {
    tab: Tab;
    sessionId: string;
    /** The pane's tab-list key; files open beside the session. */
    workspaceKey: string;
    /** The workspace repository the Changes pane shows. */
    repoPath: string | null;
    onClose: () => void;
}

/** An agent-reported path as the backend's file APIs spell it; relative paths are the session's. */
function resolveSessionPath(path: string, cwd: string | null, flavour: PathFlavour): string | null {
    const within = cwd ? resolveWithin(path, cwd, flavour) : null;
    if (within) return within;
    return isAbsolutePath(path, flavour) ? path : null;
}

/** The repo-relative path Git status and diffs use, or null outside the repository. */
function repoRelativePath(absolute: string, repoPath: string, flavour: PathFlavour): string | null {
    const relative = relativeTo(repoPath, absolute, flavour);
    if (!relative) return null;
    return flavour === "windows" ? relative.replace(/\\/g, "/") : relative;
}

function SdkSessionPane({ tab, sessionId, workspaceKey, repoPath, onClose }: SdkSessionPaneProps) {
    const backendId = useWorkspaceBackend();
    const transport = useMemo(
        () => (backendId ? createDesktopSdkTransport(backendId) : null),
        [backendId],
    );
    const cwd = tab.cwd ?? repoPath;
    const agentType = supportsSdkMode(tab.type) ? tab.type : undefined;

    const callbacks = useMemo<SdkSessionHostCallbacks>(() => {
        const flavour = backendPathFlavour(backendId);
        return {
            onOpenFile(path, line) {
                const resolved = resolveSessionPath(path, cwd, flavour);
                if (resolved) void openFileInApp(resolved, workspaceKey, undefined, line);
            },
            onOpenDiff(path) {
                const base = baseWorkspaceKey(workspaceKey);
                const resolved = resolveSessionPath(path, cwd, flavour);
                const relative =
                    resolved && repoPath ? repoRelativePath(resolved, repoPath, flavour) : null;
                if (relative) focusChangesFile(base, relative);
                openSingletonTab(base, "changes", "Changes");
            },
        };
    }, [backendId, cwd, repoPath, workspaceKey]);

    if (tab.sessionState === "interrupted" || tab.sessionState === "resuming") {
        return (
            <InterruptedSessionBanner
                tab={tab}
                sessionId={sessionId}
                resuming={tab.sessionState === "resuming"}
                onClose={onClose}
            />
        );
    }

    if (!backendId || !transport) {
        return <div className="text-muted-foreground p-3">This workspace has no machine</div>;
    }

    return (
        <SdkSessionView
            backendId={backendId}
            sessionId={sessionId}
            transport={transport}
            agentType={agentType}
            workspaceRoot={cwd ?? undefined}
            callbacks={callbacks}
            interruptOnEscape
        />
    );
}

interface InterruptedSessionBannerProps {
    tab: Tab;
    sessionId: string;
    resuming: boolean;
    onClose: () => void;
}

function InterruptedSessionBanner({
    tab,
    sessionId,
    resuming,
    onClose,
}: InterruptedSessionBannerProps) {
    const [error, setError] = useState<string | null>(null);
    const canResume = tab.resumeAvailable !== false;

    const handleResume = useCallback(() => {
        setError(null);
        useSessionStore
            .getState()
            .resumeSession(sessionId)
            .catch((err: unknown) => {
                setError(err instanceof Error ? err.message : String(err));
            });
    }, [sessionId]);

    return (
        <div className="bg-background flex flex-1 items-center justify-center p-6">
            <div
                data-testid="sdk-interrupted-banner"
                className="border-warning/40 bg-warning/10 flex w-full max-w-md flex-col gap-3 rounded-xl border p-5">
                <h2 className="text-warning text-base font-semibold">
                    {resuming ? "Resuming session…" : "Session interrupted"}
                </h2>
                <p className="text-muted-foreground text-sm leading-relaxed">
                    {canResume
                        ? `${tab.label} stopped when the backend restarted. Resume to continue this conversation, or close it.`
                        : `${tab.label} stopped when the backend restarted and cannot be resumed.`}
                </p>
                {error && (
                    <p role="alert" className="text-destructive text-xs break-words">
                        {error}
                    </p>
                )}
                <div className="flex gap-2 pt-1">
                    {canResume && (
                        <Button onClick={handleResume} disabled={resuming}>
                            Resume Session
                        </Button>
                    )}
                    <Button variant="outline" onClick={onClose} disabled={resuming}>
                        Close
                    </Button>
                </div>
            </div>
        </div>
    );
}

export { SdkSessionPane };
