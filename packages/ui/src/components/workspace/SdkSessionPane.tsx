import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
    DEFAULT_CHAT_FOLLOW_UP_BEHAVIOR,
    MSG,
    supportsSdkMode,
    type ChatNotifications,
    type ChatSettings,
    type SessionSetNotificationsPayload,
} from "@taskflow/shared";
import {
    makeSdkSessionKey,
    SdkSessionView,
    useSdkComposerConfigOptions,
    useSdkSessionStore,
    type SdkSessionHostCallbacks,
} from "@taskflow/session-ui";
import type { Tab } from "@/stores/session-store";
import { useSessionStore } from "@/stores/session-store";
import { registerRenderedSdkSession } from "@/stores/sdk-session-visits";
import { focusChangesFile } from "@/stores/diff-store";
import { baseWorkspaceKey } from "@/stores/session-helpers";
import { useWorkspaceBackend } from "@/hooks/useWorkspaceBackend";
import { useSettingsStore } from "@/stores/settings-store";
import { useBackendStore } from "@/stores/backend-store";
import { useRestartStore } from "@/stores/restart-store";
import { useUIStore } from "@/stores/ui-store";
import { useIsLocalBackend } from "@/hooks/useIsLocalBackend";
import { sendRequest } from "@/lib/connection-registry";
import { composerImages } from "@/lib/draft-images";
import { draftChatShown } from "@/lib/draft-sync";
import { desktopSdkTransport } from "@/lib/sdk-transport";
import { cachedFileStat } from "@/lib/file-stat";
import { openFileInApp } from "@/lib/open-file";
import { openFolder } from "@/lib/open-folder";
import { openSession, sessionOwner } from "@/lib/open-session";
import { isAbsolutePath, resolveFrom, type PathFlavour } from "@/lib/path-flavour";
import {
    backendPathFlavour,
    droppedPaths,
    openExternalUrl,
    openUrlInApp,
} from "@/components/panes/terminal/terminal-links";
import { Button } from "@/components/ui/button";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { openSingletonTab } from "./open-singleton-tab";
import { UnsentText } from "./UnsentText";
import { ChatGallery } from "./ChatGallery";

const COMPOSER_OPTIONS_ICON = <PenIcon name="settings" className="h-4 w-4" />;
const RESTART_NOTICE = "Taskflow is about to restart. Messages will be sent afterwards.";
/** How long a browser download's frame stays: the response has started well before then. */
const DOWNLOAD_FRAME_MS = 60_000;

/**
 * Downloads an attachment URL in a browser through a hidden frame, so a failed request (a 404
 * without attachment headers) loads there instead of replacing the chat.
 */
function downloadInFrame(url: string) {
    const frame = document.createElement("iframe");
    frame.hidden = true;
    frame.dataset.mediaDownload = "";
    frame.src = url;
    document.body.appendChild(frame);
    setTimeout(() => frame.remove(), DOWNLOAD_FRAME_MS);
}

interface SdkSessionPaneProps {
    tab: Tab;
    sessionId: string;
    /** The pane's tab-list key; files open beside the session. */
    workspaceKey: string;
    /** The workspace's directory, for sessions that report no cwd of their own. */
    workingDir: string | null;
    /** Owning project id, used for per-project agent model discovery (e.g. Codex). */
    projectId?: string;
    /** Agent account used at launch, when applicable (e.g. Codex). */
    account?: string;
    /** False for the split pane that is not the active one: its input must not take focus. */
    paneFocused?: boolean;
    onClose: () => void;
}

type ChatFontStyle = CSSProperties & Record<`--${string}`, string>;

/**
 * The chat's font. Session text is sized with Tailwind's rem-based `text-*` utilities, which read
 * `--text-*`: scaling those here makes the setting's size the message text size (`text-sm`) and
 * keeps smaller and larger text in proportion.
 */
function chatFontStyle(chat: ChatSettings | undefined): ChatFontStyle | undefined {
    if (!chat) return undefined;
    const size = (px: number) => `calc(${chat.fontSize}px * ${px} / 14)`;
    return {
        fontFamily: chat.fontFamily || undefined,
        fontSize: `${chat.fontSize}px`,
        "--text-xs": size(12),
        "--text-sm": size(14),
        "--text-base": size(16),
        "--text-lg": size(18),
    };
}

/** An agent-reported path as the backend's file APIs spell it; relative paths are the session's. */
function resolveSessionPath(path: string, cwd: string | null, flavour: PathFlavour): string | null {
    if (cwd) return resolveFrom(path, cwd, flavour);
    return isAbsolutePath(path, flavour) ? path : null;
}

function SdkSessionPane({
    tab,
    sessionId,
    workspaceKey,
    workingDir,
    projectId,
    account,
    paneFocused = true,
    onClose,
}: SdkSessionPaneProps) {
    const backendId = useWorkspaceBackend();
    const transport = backendId ? desktopSdkTransport(backendId) : null;
    const cwd = tab.cwd ?? workingDir;
    const agentType = supportsSdkMode(tab.type) ? tab.type : undefined;
    const chatSettings = useSettingsStore((s) => s.settings?.chat);
    // The record is replaced only when its origin or support changes, which rebuilds the
    // chat's media URL cache.
    const media = useBackendStore((s) => (backendId ? s.mediaById[backendId] : undefined));
    // A remote chat goes on; only this machine's backend restarts with the app.
    const isLocal = useIsLocalBackend(backendId);
    const restartWaiting = useRestartStore((s) => s.view.phase === "waiting");
    const fontStyle = useMemo(() => chatFontStyle(chatSettings), [chatSettings]);
    const [optionsOpen, setOptionsOpen] = useState(false);

    const sessionKey = backendId ? makeSdkSessionKey(backendId, sessionId) : null;
    const [prevSessionKey, setPrevSessionKey] = useState(sessionKey);
    if (prevSessionKey !== sessionKey) {
        setPrevSessionKey(sessionKey);
        setOptionsOpen(false);
    }

    const callbacks = useMemo<SdkSessionHostCallbacks>(() => {
        const flavour = backendPathFlavour(backendId);
        return {
            onOpenFile(path, line) {
                const resolved = resolveSessionPath(path, cwd, flavour);
                if (resolved) void openFileInApp(resolved, workspaceKey, undefined, line);
            },
            async findFile(path, folders) {
                for (const folder of ["", ...folders]) {
                    const base = folder ? resolveSessionPath(folder, cwd, flavour) : cwd;
                    const resolved = resolveSessionPath(path, base, flavour);
                    if (!resolved) continue;
                    const stat = await cachedFileStat(backendId, resolved);
                    if (stat.exists) return { path: resolved, isDirectory: stat.isDirectory };
                    if (isAbsolutePath(path, flavour)) break;
                }
                return null;
            },
            onOpenFolder(path) {
                openFolder(path, backendId, flavour);
            },
            onOpenDiff(path) {
                const base = baseWorkspaceKey(workspaceKey);
                const resolved = resolveSessionPath(path, cwd, flavour);
                if (resolved) focusChangesFile(base, resolved);
                openSingletonTab(base, "changes", "Changes");
            },
            onDownloadMedia(url) {
                // Minted against this pane's backend (an SSH machine's tunnel too), whichever
                // backend is primary.
                if (!media || !url.startsWith(`${media.origin.replace(/\/+$/, "")}/api/media/`))
                    return;
                if (window.taskflow) void window.taskflow.downloadMediaUrl(url);
                else downloadInFrame(url);
            },
            onOpenUrl: (url) => openUrlInApp(url, workspaceKey),
            // The system browser, not an app window.
            onOpenExternalUrl: openExternalUrl,
            chatOpener(chatId) {
                const owner = backendId ? sessionOwner(backendId, chatId) : null;
                if (!backendId || !owner) return null;
                return () => void openSession(backendId, owner, chatId);
            },
            // A dropped or picked file is on this machine; an agent elsewhere can't open it.
            filePathText:
                isLocal && window.taskflow
                    ? (files) => {
                          const paths = files.map((file) => window.taskflow?.getPathForFile(file));
                          if (!paths.every((path) => path)) return null;
                          return droppedPaths(
                              paths.flatMap((path) => path ?? []),
                              sessionId,
                              undefined,
                              projectId,
                          );
                      }
                    : undefined,
        };
    }, [backendId, cwd, workspaceKey, media, isLocal, sessionId, projectId]);

    // The chat's own machine is the one that notifies. One from before Mobile Access has no section.
    const mobileAccess = useSettingsStore((s) =>
        backendId ? s.byBackend[backendId]?.mobileAccess?.enabled : false,
    );
    const ownNotifications = tab.notifications ?? null;
    const notifications = useMemo(() => {
        if (!backendId || !mobileAccess) return undefined;
        return {
            value: ownNotifications,
            async onChange(value: ChatNotifications | null) {
                const payload: SessionSetNotificationsPayload = { sessionId, notifications: value };
                await sendRequest(backendId, MSG.SESSION_SET_NOTIFICATIONS, payload);
            },
        };
    }, [backendId, mobileAccess, ownNotifications, sessionId]);

    const interrupted = tab.sessionState === "interrupted" || tab.sessionState === "resuming";
    const snapshotMeta = useSdkSessionStore((s) =>
        sessionKey ? s.sessions[sessionKey]?.snapshotMeta : undefined,
    );
    const conversationShowing = useSdkSessionStore(
        (s) => !!sessionKey && s.sessions[sessionKey]?.connectionState === "ready",
    );
    const { configOptions, modelsLoading, modelsError, retryModels } = useSdkComposerConfigOptions({
        backendId,
        transport,
        agentType: agentType ?? snapshotMeta?.agentType,
        currentModel: snapshotMeta?.config?.model,
        projectId,
        account,
        enabled: optionsOpen && !interrupted,
    });
    /** Not there until the chat has loaded. */
    const [composerInput, setComposerInput] = useState<HTMLTextAreaElement | null>(null);
    // Not a reason to focus by itself: a click that activates this pane goes to what it hit.
    const paneFocusedRef = useRef(paneFocused);
    useEffect(() => {
        paneFocusedRef.current = paneFocused;
    }, [paneFocused]);
    const panelActive = useUIStore((s) => s.focusedPanel === "workspace" && !s.navigationMode);
    // A chat that is started or switched to is ready to type in.
    useEffect(() => {
        if (!composerInput || !panelActive || !paneFocusedRef.current) return;
        // After the menu or dialog that started it has given the focus back.
        const frame = requestAnimationFrame(() => {
            // The click that activated the panel went to an answer field or a button in the chat.
            const chat = composerInput.closest("[data-sdk-chat-pane]");
            if (!chat?.contains(document.activeElement)) composerInput.focus();
        });
        return () => cancelAnimationFrame(frame);
    }, [composerInput, panelActive]);

    // Viewing a live, connected session marks its outcome seen (when the window has focus).
    useEffect(() => {
        if (!backendId || interrupted || !conversationShowing) return;
        return registerRenderedSdkSession(backendId, sessionId);
    }, [backendId, sessionId, interrupted, conversationShowing]);

    // Not by the connection: a chat that is only reconnecting hasn't been left.
    useEffect(() => {
        if (backendId) return draftChatShown(backendId, sessionId);
    }, [backendId, sessionId]);

    const banner = interrupted ? (
        <InterruptedSessionBanner
            tab={tab}
            sessionId={sessionId}
            sessionKey={sessionKey}
            resuming={tab.sessionState === "resuming"}
            onClose={onClose}
        />
    ) : null;

    if (!backendId || !transport || !sessionKey) {
        return (
            banner ?? <div className="text-muted-foreground p-3">This workspace has no machine</div>
        );
    }

    // One view instance across interrupted -> live, so the transcript stays up until the
    // live snapshot replaces it. `min-w-0`: as a flex item the pane would otherwise be at
    // least as wide as the transcript's longest unbreakable line, and get clipped.
    return (
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col" style={fontStyle}>
            {banner}
            <div className="@container relative flex min-h-0 min-w-0 flex-1">
                <SdkSessionView
                    backendId={backendId}
                    sessionId={sessionId}
                    transport={transport}
                    agentType={agentType}
                    workspaceRoot={cwd ?? undefined}
                    callbacks={callbacks}
                    configOptions={configOptions}
                    modelsLoading={modelsLoading}
                    modelsError={modelsError}
                    onRetryModels={retryModels}
                    onOptionsOpenChange={setOptionsOpen}
                    notifications={notifications}
                    interruptOnEscape
                    composerOptionsIcon={COMPOSER_OPTIONS_ICON}
                    readOnly={interrupted}
                    media={media}
                    sidePanel={
                        <ChatGallery
                            key={sessionKey}
                            cwd={cwd}
                            windows={backendPathFlavour(backendId) === "windows"}
                            focused={paneFocused}
                            sessionKey={sessionKey}
                            sessionId={sessionId}
                            transport={transport}
                        />
                    }
                    composerImages={composerImages(sessionKey)}
                    onComposerInputChange={setComposerInput}
                    composerNotice={isLocal && restartWaiting ? RESTART_NOTICE : null}
                    hideWorkDetails={chatSettings?.hideWorkDetails ?? false}
                    followUpBehavior={
                        chatSettings?.followUpBehavior ?? DEFAULT_CHAT_FOLLOW_UP_BEHAVIOR
                    }
                />
            </div>
        </div>
    );
}

interface InterruptedSessionBannerProps {
    tab: Tab;
    sessionId: string;
    sessionKey: string | null;
    resuming: boolean;
    onClose: () => void;
}

function InterruptedSessionBanner({
    tab,
    sessionId,
    sessionKey,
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
        <div
            data-testid="sdk-interrupted-banner"
            className="border-warning/40 bg-warning/10 flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-3">
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <h2 className="text-warning text-sm font-semibold">
                    {resuming
                        ? "Resuming session…"
                        : tab.restoreError
                          ? "Conversation can't be continued"
                          : "Session interrupted"}
                </h2>
                <p className="text-muted-foreground text-xs leading-relaxed">
                    {tab.restoreError
                        ? `${tab.restoreError} You can still read it here.`
                        : resuming
                          ? `Starting the agent to continue ${tab.label}.`
                          : canResume
                            ? `${tab.label} stopped when the backend restarted. Resume to continue this conversation, or close it.`
                            : `${tab.label} stopped when the backend restarted and cannot be resumed.`}
                </p>
                {error && (
                    <p role="alert" className="text-destructive text-xs break-words">
                        {error}
                    </p>
                )}
            </div>
            {sessionKey && <UnsentText sessionKey={sessionKey} />}
            <div className="flex shrink-0 gap-2">
                {canResume && (
                    <Button size="sm" onClick={handleResume} disabled={resuming}>
                        Resume Session
                    </Button>
                )}
                <Button size="sm" variant="outline" onClick={onClose} disabled={resuming}>
                    Close
                </Button>
            </div>
        </div>
    );
}

export { SdkSessionPane };
