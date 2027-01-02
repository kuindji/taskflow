import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Terminal } from "@xterm/xterm";
import { useSessionStore } from "@/stores/session-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useUIStore } from "@/stores/ui-store";
import { useMarkdownInputStore, getEditor } from "@/stores/markdown-input-store";
import { usePanelActivation } from "@/hooks/usePanelActivation";
import { cn } from "@/lib/utils";
import "@xterm/xterm/css/xterm.css";

import {
    terminalCache,
    getOrCreateTerminal,
    destroyTerminal,
    cancelDetach,
    scheduleDetach,
    type CachedTerminal,
} from "./terminal/terminal-lifecycle";
import { isSameGrid } from "./terminal/terminal-grid";
import { fitTerminal, onTerminalInput, refreshTerminal } from "./terminal/terminal-utils";
import { MarkdownInputHelper } from "./terminal/MarkdownInputHelper";
import { releaseInputDraft } from "./terminal/terminal-input-draft";
import { droppedPaths, droppedText, droppedUris } from "./terminal/terminal-links";
import { useTerminalModifierBlur } from "./terminal/useTerminalModifierBlur";
import type { Tab } from "@/stores/session-helpers";
import { Button } from "@/components/ui/button";
import type { TerminalGrid } from "@taskflow/shared";
import { useWorkspaceBackend } from "@/hooks/useWorkspaceBackend";
import { useIsLocalBackend } from "@/hooks/useIsLocalBackend";

const RESIZE_DEBOUNCE_MS = 250;

interface TerminalPaneProps {
    taskId?: string;
    projectId?: string;
    master?: boolean;
    sessionId: string;
    sessionType: Tab["type"];
    sessionState?: Tab["sessionState"];
    resumeAvailable?: boolean;
    visible: boolean;
    /** False for the split pane that is not the active one: its terminal must not take focus. */
    paneFocused?: boolean;
    /** Closes the pane's tab, from the notice of an interrupted session. */
    onClose: () => void;
}

/** A hidden terminal gives up its size. A shown one says its size once it is measured. */
function setTerminalVisible(cached: CachedTerminal, visible: boolean): void {
    if (cached.writer.visible === visible) return;
    cached.writer.visible = visible;
    if (!visible && cached.sizing.own()) cached.show();
}

function TerminalPane({
    taskId,
    projectId,
    master,
    sessionId,
    sessionType,
    sessionState,
    resumeAvailable = false,
    visible,
    paneFocused = true,
    onClose,
}: TerminalPaneProps) {
    const containerRef = useRef<HTMLDivElement>(null);
    const termRef = useRef<Terminal | null>(null);
    const cachedRef = useRef<CachedTerminal | null>(null);
    /** Where to say that another device limits the size: in the screen, beside or below it. */
    const [limit, setLimit] = useState<{ screen: Element; isBelow: boolean } | null>(null);
    const visibleRef = useRef(visible);
    const interrupted = sessionState === "interrupted" || sessionState === "resuming";
    const interruptedRef = useRef(interrupted);
    interruptedRef.current = interrupted;
    // Read by the focus paths without re-running them: activating a split pane
    // by pointer must not pull focus off whatever the pointer opened there.
    const paneFocusedRef = useRef(paneFocused);
    paneFocusedRef.current = paneFocused;
    const sessionStatus = useSessionStore((s) => s.sessionStatus[sessionId]);
    const isInitializing = sessionStatus === "initializing";
    const lastSentSizeRef = useRef<TerminalGrid | null>(null);
    const fitFrameRef = useRef<number | null>(null);
    const fitRetryTimeoutRef = useRef<number | null>(null);
    const resizeDebounceTimeoutRef = useRef<number | null>(null);
    const [dragOver, setDragOver] = useState(false);
    const dragCounterRef = useRef(0);
    const sendInput = useSessionStore((s) => s.sendInput);
    const noteTerminalSize = useSessionStore((s) => s.noteTerminalSize);
    const resumeSession = useSessionStore((s) => s.resumeSession);
    const [resumeError, setResumeError] = useState<string | null>(null);
    const focusedPanel = useUIStore((s) => s.focusedPanel);
    const isLocal = useIsLocalBackend(useWorkspaceBackend());
    const isLocalRef = useRef(isLocal);
    isLocalRef.current = isLocal;

    // Stable callback for sendInput so we can use it in the data handler
    const sendInputRef = useRef(sendInput);
    sendInputRef.current = sendInput;

    const noteTerminalSizeRef = useRef(noteTerminalSize);
    noteTerminalSizeRef.current = noteTerminalSize;

    const sendSizeIfNeeded = useCallback(
        (force = false) => {
            const next = cachedRef.current?.sizing.own();
            if (!next || (!force && isSameGrid(lastSentSizeRef.current, next))) return;
            lastSentSizeRef.current = next;
            noteTerminalSizeRef.current(sessionId, next);
            cachedRef.current?.show();
        },
        [sessionId],
    );

    const scheduleFit = useCallback(
        (forceResize = false, focus = false, scrollToBottom = false, retries = 5) => {
            if (fitFrameRef.current !== null) {
                cancelAnimationFrame(fitFrameRef.current);
            }
            if (fitRetryTimeoutRef.current !== null) {
                window.clearTimeout(fitRetryTimeoutRef.current);
                fitRetryTimeoutRef.current = null;
            }
            fitFrameRef.current = requestAnimationFrame(() => {
                fitFrameRef.current = null;
                const cached = cachedRef.current;
                if (!visibleRef.current || !cached || !termRef.current) return;

                if (!fitTerminal(cached.fit, cached.sizing)) {
                    if (retries > 0) {
                        // Use setTimeout with backoff instead of rAF for retries.
                        // After off-screen→on-screen transitions the browser may
                        // need several layout passes before the container reports
                        // real dimensions to proposeDimensions().
                        const delay = Math.min(50 * Math.pow(2, 5 - retries), 400);
                        fitRetryTimeoutRef.current = window.setTimeout(() => {
                            fitRetryTimeoutRef.current = null;
                            scheduleFit(forceResize, focus, scrollToBottom, retries - 1);
                        }, delay);
                    } else if (focus && termRef.current) {
                        termRef.current.focus();
                    }
                    return;
                }

                sendSizeIfNeeded(forceResize);

                if (scrollToBottom) termRef.current.scrollToBottom();
                refreshTerminal(termRef.current);
                if (focus) termRef.current.focus();
            });
        },
        [sendSizeIfNeeded],
    );

    const scheduleResizeObserverFit = useCallback(() => {
        if (resizeDebounceTimeoutRef.current !== null) {
            window.clearTimeout(resizeDebounceTimeoutRef.current);
        }
        resizeDebounceTimeoutRef.current = window.setTimeout(() => {
            resizeDebounceTimeoutRef.current = null;
            scheduleFit();
        }, RESIZE_DEBOUNCE_MS);
    }, [scheduleFit]);

    useEffect(() => {
        if (!containerRef.current) return;

        // Cancel any pending detach from a previous unmount
        cancelDetach(sessionId);

        const cached = getOrCreateTerminal(sessionId, taskId, projectId, master);
        const { term, element, sizing } = cached;
        setTerminalVisible(cached, visible);

        termRef.current = term;
        cachedRef.current = cached;

        // Attach the cached element into the container
        containerRef.current.appendChild(element);

        // Start restoring snapshot/history as soon as the terminal is attached.
        // Viewport preservation during subsequent fits handles reflow safely.
        void cached.ensureHistoryLoaded().catch(() => undefined);

        if (visible) {
            // Preserve viewport on tab restore; initial history restore owns
            // its bottom position instead of fit forcing it.
            scheduleFit(
                true,
                useUIStore.getState().focusedPanel === "workspace" && paneFocusedRef.current,
                false,
            );
        }

        // Shift+Enter → send the same escape sequence as Alt+Enter (\x1b\r)
        // so Claude Code treats it as "newline without submit".
        term.attachCustomKeyEventHandler((event) => {
            if (event.shiftKey && event.key === "Enter") {
                if (event.type === "keydown") {
                    if (!interruptedRef.current) {
                        cached.attachment.forwardInput("\x1b\r", (data) =>
                            sendInputRef.current(sessionId, data),
                        );
                    }
                }
                return false; // prevent xterm default handling for all event phases
            }

            // ⌘⇧E — toggle markdown input helper
            if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.code === "KeyE") {
                if (event.type === "keydown") {
                    useMarkdownInputStore.getState().toggle(sessionId);
                }
                return false;
            }

            // Let modifier keys bubble so usePanelNavigation can track Cmd/Shift state
            if (event.key === "Meta" || event.key === "Shift") return false;

            // Let Cmd+digit bubble for number navigation (tab/sidebar switching)
            if ((event.metaKey || event.ctrlKey) && /^[1-9]$/.test(event.key)) return false;

            // Let Cmd+Arrow bubble for sidebar/panel navigation
            if ((event.metaKey || event.ctrlKey) && /^Arrow(Up|Down|Left|Right)$/.test(event.key))
                return false;

            // Let Cmd+/ bubble for keyboard shortcuts dialog
            if ((event.metaKey || event.ctrlKey) && event.key === "/") return false;

            return true;
        });

        // User input: only active while mounted
        const stopInput = onTerminalInput(term, (data, typed) => {
            if (interruptedRef.current) return;
            cached.attachment.forwardInput(data, (value) =>
                sendInputRef.current(sessionId, value, typed),
            );
        });

        const updateLimit = () => {
            const screen = element.querySelector(".xterm-screen");
            const own = sizing.own();
            const drawn = sizing.draw();
            if (!screen || !own || !drawn || !sizing.limited()) setLimit(null);
            else setLimit({ screen, isBelow: drawn.rows < own.rows });
        };
        updateLimit();
        const stopSizing = sizing.subscribe(updateLimit);

        // Debounce resize observer churn so PTY size only updates after layout settles.
        const resizeObserver = new ResizeObserver(() => {
            if (!visibleRef.current) return;
            scheduleResizeObserverFit();
        });
        resizeObserver.observe(containerRef.current);

        return () => {
            resizeObserver.disconnect();
            stopInput();
            stopSizing();
            if (fitFrameRef.current !== null) {
                cancelAnimationFrame(fitFrameRef.current);
                fitFrameRef.current = null;
            }
            if (fitRetryTimeoutRef.current !== null) {
                window.clearTimeout(fitRetryTimeoutRef.current);
                fitRetryTimeoutRef.current = null;
            }
            if (resizeDebounceTimeoutRef.current !== null) {
                window.clearTimeout(resizeDebounceTimeoutRef.current);
                resizeDebounceTimeoutRef.current = null;
            }
            // Schedule delayed destruction instead of immediate teardown.
            // If the terminal remounts within DETACH_GRACE_MS (e.g., rapid
            // tab switch), the pending detach is cancelled and the cached
            // instance is reused.
            scheduleDetach(sessionId);
            termRef.current = null;
            cachedRef.current = null;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- terminal setup should not re-run on visibility or panel focus change
    }, [projectId, scheduleFit, scheduleResizeObserverFit, sessionId, taskId]);

    useEffect(() => {
        visibleRef.current = visible;
        // Hidden, it gives its size up, so whichever fit runs first once shown has to send it.
        if (!visible) lastSentSizeRef.current = null;
        const cached = terminalCache.get(sessionId);
        if (cached) setTerminalVisible(cached, visible);
    }, [sessionId, visible]);

    useEffect(() => {
        if (!visible || !termRef.current) return;
        // Force viewport recalculation when becoming visible or when a resumed
        // session becomes live. The forced resize gives the replacement PTY the
        // current dimensions even if xterm's own size did not change.
        // Don't force scrollToBottom — preserve the user's scroll position.
        // Skip focus during navigation mode — usePanelActivation handles that.
        const { focusedPanel: currentFocusedPanel, navigationMode } = useUIStore.getState();
        const shouldFocus =
            currentFocusedPanel === "workspace" && paneFocusedRef.current && !navigationMode;
        scheduleFit(true, shouldFocus, false);
    }, [interrupted, visible, sessionId, scheduleFit]);

    // Dedicated focus effect — independent of fit/resize logic.
    // Uses rAF for fast path + bounded retry loop as fallback for cases
    // where the terminal element isn't ready yet (freshly mounted, layout pending).
    useEffect(() => {
        if (!visible || !paneFocusedRef.current || focusedPanel !== "workspace") return;
        // Skip during navigation mode — usePanelActivation handles deferred focus.
        if (useUIStore.getState().navigationMode) return;

        let cancelled = false;
        let attempts = 0;
        const MAX_ATTEMPTS = 10;
        const ATTEMPT_INTERVAL = 50;

        function tryFocus() {
            if (cancelled) return;
            const editorOpen = getEditor(useMarkdownInputStore.getState(), sessionId).isOpen;
            if (editorOpen) return;
            attempts++;
            const term = termRef.current;
            if (term) {
                term.focus();
                return;
            }
            if (attempts < MAX_ATTEMPTS) {
                setTimeout(tryFocus, ATTEMPT_INTERVAL);
            }
        }

        const rafId = requestAnimationFrame(tryFocus);

        return () => {
            cancelled = true;
            cancelAnimationFrame(rafId);
        };
    }, [focusedPanel, visible, sessionId]);

    // Panel activation: focus terminal (or markdown editor) when navigation mode ends.
    usePanelActivation(
        "workspace",
        useCallback(() => {
            if (!visible || !paneFocusedRef.current) return;
            const editorOpen = getEditor(useMarkdownInputStore.getState(), sessionId).isOpen;
            if (editorOpen) return; // markdown editor keeps its own focus
            termRef.current?.focus();
        }, [visible, sessionId]),
    );

    // Blur xterm during Cmd+Shift so modifier events bubble to global handlers.
    useTerminalModifierBlur(containerRef, termRef, sessionId, visible);

    const terminalFontFamily = useSettingsStore((s) => s.settings?.terminal?.fontFamily);
    const terminalFontSize = useSettingsStore((s) => s.settings?.terminal?.fontSize);

    useEffect(() => {
        const cached = terminalCache.get(sessionId);
        if (!cached || terminalFontFamily === undefined || terminalFontSize === undefined) return;
        cached.term.options.fontFamily = terminalFontFamily;
        cached.term.options.fontSize = terminalFontSize;
        if (visible) {
            scheduleFit(true);
        }
    }, [sessionId, scheduleFit, terminalFontFamily, terminalFontSize, visible]);

    useEffect(() => {
        if (typeof document === "undefined" || !("fonts" in document)) return;

        const handleFontMetricsChange = () => {
            if (!visibleRef.current) return;
            scheduleFit(true);
        };

        void document.fonts.ready.then(handleFontMetricsChange);
        document.fonts.addEventListener("loadingdone", handleFontMetricsChange);

        return () => {
            document.fonts.removeEventListener("loadingdone", handleFontMetricsChange);
        };
    }, [scheduleFit]);

    const handleContainerClick = useCallback(() => {
        if (interruptedRef.current) return;
        termRef.current?.focus();
    }, []);

    const handleResume = useCallback(async () => {
        setResumeError(null);
        try {
            const size = cachedRef.current?.sizing.own();
            await resumeSession(sessionId, size?.cols, size?.rows);
        } catch (error) {
            setResumeError(error instanceof Error ? error.message : "Unable to resume session");
        }
    }, [resumeSession, sessionId]);

    useEffect(() => {
        const id = sessionId;
        return () => {
            // If the terminal cache no longer has this session after the detach
            // grace period, drop its input editor state unless its tab lives on.
            window.setTimeout(() => {
                if (!terminalCache.has(id)) releaseInputDraft(id);
            }, 100);
        };
    }, [sessionId]);

    // Native drag-and-drop listeners attached in capture phase so they fire
    // before xterm.js's internal DOM elements can intercept the events.
    useEffect(() => {
        const container = containerRef.current;
        if (!container) return;

        function isAcceptableDrag(e: DragEvent) {
            if (!e.dataTransfer) return false;
            const types = Array.from(e.dataTransfer.types);
            // Taskflow's own explorer drags the session machine's paths.
            if (types.includes("application/x-taskflow-path")) return true;
            // A native drop names this machine's files, which a session on
            // another machine cannot see.
            const nativeFiles = types.includes("Files") || types.includes("text/uri-list");
            if (nativeFiles && !isLocalRef.current) return false;
            return nativeFiles || types.includes("text/plain");
        }

        function onDragOver(e: DragEvent) {
            if (!isAcceptableDrag(e)) {
                console.debug("[drop] dragover rejected, types:", e.dataTransfer?.types);
                return;
            }
            e.preventDefault();
            e.stopPropagation();
            if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
        }

        function onDragEnter(e: DragEvent) {
            if (!isAcceptableDrag(e)) return;
            e.preventDefault();
            e.stopPropagation();
            dragCounterRef.current++;
            setDragOver(true);
        }

        function onDragLeave(e: DragEvent) {
            e.stopPropagation();
            dragCounterRef.current--;
            if (dragCounterRef.current <= 0) {
                dragCounterRef.current = 0;
                setDragOver(false);
            }
        }

        function forwardInput(data: string) {
            terminalCache
                .get(sessionId)
                ?.attachment.forwardInput(data, (value) => sendInputRef.current(sessionId, value));
        }

        function onDrop(e: DragEvent) {
            e.preventDefault();
            e.stopPropagation();
            dragCounterRef.current = 0;
            setDragOver(false);

            if (!e.dataTransfer) return;
            if (interruptedRef.current) return;

            const types = Array.from(e.dataTransfer.types);
            console.debug("[drop] drop event, types:", types);

            // Internal file tree drop
            const taskflowPath = e.dataTransfer.getData("application/x-taskflow-path");
            if (taskflowPath) {
                const input = droppedPaths([taskflowPath], sessionId, taskId, projectId, master);
                console.debug("[drop] taskflow path:", taskflowPath, "->", input);
                forwardInput(input);
                return;
            }

            // Native file drop (Finder / OS file manager)
            const files = e.dataTransfer.files;
            if (files.length > 0) {
                const paths: string[] = [];
                for (let i = 0; i < files.length; i++) {
                    const file = files[i];
                    const filePath = window.taskflow?.getPathForFile(file) ?? "";
                    console.debug("[drop] file:", file.name, "path:", filePath);
                    if (filePath) paths.push(filePath);
                }
                if (paths.length > 0) {
                    console.debug("[drop] sending paths:", paths);
                    forwardInput(droppedPaths(paths, sessionId, taskId, projectId, master));
                }
                return;
            }

            // Fallback: URI list (macOS Finder sometimes uses this)
            const uriList = e.dataTransfer.getData("text/uri-list");
            if (uriList) {
                const input = droppedUris(uriList, sessionId, taskId, projectId, master);
                if (input !== null) {
                    console.debug("[drop] uri-list paths:", input);
                    forwardInput(input);
                    return;
                }
            }

            // Fallback: plain text
            const plainText = e.dataTransfer.getData("text/plain");
            if (plainText) {
                console.debug("[drop] plain text:", plainText);
                forwardInput(droppedText(plainText, sessionId, taskId, projectId, master));
            }
        }

        const opts = { capture: true };
        container.addEventListener("dragover", onDragOver, opts);
        container.addEventListener("dragenter", onDragEnter, opts);
        container.addEventListener("dragleave", onDragLeave, opts);
        container.addEventListener("drop", onDrop, opts);

        return () => {
            container.removeEventListener("dragover", onDragOver, opts);
            container.removeEventListener("dragenter", onDragEnter, opts);
            container.removeEventListener("dragleave", onDragLeave, opts);
            container.removeEventListener("drop", onDrop, opts);
        };
    }, [sessionId, taskId, projectId, master]);

    return (
        <div className="bg-card relative flex-1 overflow-hidden p-3">
            <div
                ref={containerRef}
                className={cn(
                    "h-full overflow-hidden",
                    dragOver && "ring-primary/50 ring-2 ring-inset",
                    interrupted && "pointer-events-none",
                )}
                style={{ overflowAnchor: "none" }}
                onClick={handleContainerClick}
            />
            {limit &&
                createPortal(
                    <span
                        className={cn(
                            "text-muted-foreground pointer-events-none absolute text-xs",
                            limit.isBelow
                                ? "top-full left-0 pt-2 whitespace-nowrap"
                                : "top-0 left-full w-32 pl-3",
                        )}>
                        Sized for another device
                    </span>,
                    limit.screen,
                )}
            {isInitializing && (
                <div className="absolute inset-0 flex items-center justify-center">
                    <div className="flex flex-col items-center gap-3">
                        <div className="border-muted-foreground h-6 w-6 animate-spin rounded-full border-2 border-t-transparent" />
                        <span className="text-muted-foreground text-sm">Starting agent...</span>
                    </div>
                </div>
            )}
            {interrupted && (
                <div className="absolute inset-x-6 bottom-6 z-20 flex justify-center">
                    <div className="bg-background/95 border-border max-w-lg rounded-lg border p-4 shadow-lg backdrop-blur">
                        <div className="text-sm font-medium">
                            {sessionState === "resuming"
                                ? "Resuming agent session..."
                                : "Agent session was interrupted"}
                        </div>
                        <p className="text-muted-foreground mt-1 text-xs">
                            The terminal transcript is preserved. Resume starts a new process
                            attached to the same agent conversation; pending input or approvals
                            cannot be restored.
                        </p>
                        {resumeError && (
                            <p className="text-destructive mt-2 text-xs">{resumeError}</p>
                        )}
                        <div className="mt-3 flex gap-2">
                            <Button
                                size="sm"
                                disabled={!resumeAvailable || sessionState === "resuming"}
                                onClick={() => void handleResume()}>
                                Resume
                            </Button>
                            <Button
                                size="sm"
                                variant="outline"
                                disabled={sessionState === "resuming"}
                                onClick={onClose}>
                                Close
                            </Button>
                        </div>
                        {!resumeAvailable && sessionState !== "resuming" && (
                            <p className="text-muted-foreground mt-2 text-xs">
                                This session was interrupted before its native conversation ID could
                                be captured, so it cannot be resumed safely.
                            </p>
                        )}
                    </div>
                </div>
            )}
            {!interrupted && (
                <MarkdownInputHelper sessionId={sessionId} sessionType={sessionType} />
            )}
        </div>
    );
}

// eslint-disable-next-line react-refresh/only-export-components -- destroyTerminal manages the module-level terminal cache
export { TerminalPane, destroyTerminal };
