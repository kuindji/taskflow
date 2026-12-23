import { useMobileStore } from "@taskflow/mobile-core";
import {
    makeSdkSessionKey,
    resolvePermissionFieldValue,
    sessionTurnKey,
    useSdkComposerConfigOptions,
    useSdkSessionStore,
} from "@taskflow/session-ui/core";
import { MSG, type ChatNotifications, type SessionSetNotificationsPayload } from "@taskflow/shared";
import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import { Keyboard } from "react-native";

import { useConnection } from "../connection/useConnection";
import { composerMode, errorMessage } from "../lib/composer-state";
import { findSessionContext } from "../lib/session-lookup";
import { resolveSessionView } from "../lib/session-view";
import { isUnsupportedRequest } from "../lib/unsupported-request";
import { useTheme } from "../theme/useTheme";
import type { DropdownOption } from "../ui/dropdown-context";
import { GlassMenuButton } from "../ui/GlassMenuButton";
import { confirmAndCloseSession } from "./close-session";
import { SessionOptionsSheet, type MobileConfigPatch } from "./SessionOptionsSheet";
import { sessionUi, useSessionUi } from "./session-ui-store";
import { refreshStopClock, useSessionStopMode } from "./use-session-stop-mode";

type SessionMenuAction = "chats" | "options" | "close" | `stop:${string}`;

/**
 * Header `…` action menu for an SDK session: Chats (where no panel has them), Session options, Stop / Force stop while a turn is
 * running, and Close session. Shared by the iPhone `NavBar` and iPad `WorkspaceHeader`.
 */
export function SessionMenuButton(props: {
    sessionId: string;
    /** Changing value dismisses an open menu (e.g. route blur or tab switch). */
    dismissKey?: string | number;
    /** Opens the closed chats of the session's task or project. */
    onChats?: () => void;
    /** Called after the session closes (iPhone pops back; iPad omits it). */
    onClosed?: () => void;
}): ReactElement | null {
    const theme = useTheme();
    const { sessionId, onChats } = props;
    const hasChats = onChats !== undefined;
    const { backendId, transport } = useConnection();
    const projects = useMobileStore((s) => s.projects);
    const tasks = useMobileStore((s) => s.tasks);
    const status = useMobileStore((s) => s.sessionStatuses[sessionId] ?? "idle");
    const refreshTasks = useMobileStore((s) => s.refreshTasks);

    const sessionKey = backendId ? makeSdkSessionKey(backendId, sessionId) : null;
    const sdk = useSdkSessionStore((s) => (sessionKey ? s.sessions[sessionKey] : undefined));
    const synced = useSessionUi(sessionKey ?? "", (ui) => ui.synced);

    const [optionsOpen, setOptionsOpen] = useState(false);
    const [optionsError, setOptionsError] = useState<string | null>(null);
    const [prevSessionKey, setPrevSessionKey] = useState(sessionKey);
    if (prevSessionKey !== sessionKey) {
        setPrevSessionKey(sessionKey);
        setOptionsOpen(false);
        setOptionsError(null);
    }

    const context = useMemo(
        () => findSessionContext(projects, tasks, sessionId),
        [projects, tasks, sessionId],
    );
    const ref = context?.ref;
    const sessionAccount =
        ref?.agentOptions?.type === "claude" || ref?.agentOptions?.type === "codex"
            ? ref.agentOptions.account
            : undefined;
    const view = resolveSessionView(ref, status, sdk);
    const meta = sdk?.snapshotMeta;
    const closed = meta?.state === "closed";
    const canControlLive = view === "chat" && !closed && sessionKey !== null;

    useEffect(() => {
        if (!canControlLive && optionsOpen) {
            setOptionsOpen(false);
        }
    }, [canControlLive, optionsOpen]);

    const turnKey = canControlLive ? sessionTurnKey(meta) : null;
    const connectionReady = sdk?.connectionState === "ready";
    const subscriptionCurrent = connectionReady && synced;
    const mode = useSessionStopMode(sessionKey, turnKey);
    const isStopping = mode === "interrupting" || mode === "stopping";

    const { configOptions, modelsLoading, modelsError, retryModels } = useSdkComposerConfigOptions({
        backendId,
        transport,
        agentType: meta?.agentType,
        currentModel: meta?.config?.model,
        projectId: context?.projectId,
        account: sessionAccount,
        enabled: optionsOpen && canControlLive,
    });

    const permissionField = configOptions?.permissionField ?? "permissionMode";
    const currentPermissionValue = resolvePermissionFieldValue(
        meta?.config,
        permissionField,
        configOptions?.permissionModes,
    );
    const planActive =
        currentPermissionValue === "plan" ||
        meta?.config?.permissionMode === "plan" ||
        meta?.config?.mode === "plan";

    const stopLabel =
        mode === "interrupt"
            ? "Stop"
            : mode === "interrupting" || mode === "stopping"
              ? "Stopping…"
              : mode === "force-stop"
                ? "Force stop"
                : null;

    const options = useMemo<DropdownOption<SessionMenuAction>[]>(() => {
        if (!transport || ref?.mode !== "sdk") return [];
        const list: DropdownOption<SessionMenuAction>[] = [];
        if (hasChats) list.push({ value: "chats", label: "Chats", icon: "chats" });
        if (canControlLive) {
            list.push({
                value: "options",
                label: "Session options",
                icon: "settings",
                meta: planActive ? "Plan" : undefined,
            });
            if (stopLabel && turnKey !== null) {
                list.push({
                    value: `stop:${turnKey}`,
                    label: stopLabel,
                    icon: "stop",
                    tone: mode === "force-stop" ? "destructive" : "warning",
                    disabled: isStopping || !subscriptionCurrent,
                });
            }
        }
        list.push({
            value: "close",
            label: "Close session",
            icon: "close",
            tone: "destructive",
            dividerBefore: list.length > 0,
        });
        return list;
    }, [
        transport,
        ref?.mode,
        hasChats,
        canControlLive,
        planActive,
        stopLabel,
        turnKey,
        mode,
        isStopping,
        subscriptionCurrent,
    ]);

    const pressStop = useCallback(
        async (pressedTurnKey: string) => {
            if (!transport || !sessionKey || !sessionUi.isSynced(sessionKey)) return;
            const liveSession = useSdkSessionStore.getState().sessions[sessionKey];
            if (liveSession?.connectionState !== "ready") return;
            const liveTurnKey = sessionTurnKey(liveSession.snapshotMeta);
            if (liveTurnKey === null || liveTurnKey !== pressedTurnKey) return;
            const currentStop = sessionUi.getStop(sessionKey);
            const liveNow = Date.now();
            const liveMode = composerMode(liveTurnKey, currentStop, liveNow);
            const expectedTurnId = liveSession.snapshotMeta.activeTurnId ?? undefined;

            if (liveMode === "interrupt") {
                refreshStopClock();
                sessionUi.setComposerError(sessionKey, null);
                sessionUi.updateStop(sessionKey, () => ({
                    interruptedTurnKey: pressedTurnKey,
                    interruptedAt: liveNow,
                    forceSentTurnKey: null,
                }));
                try {
                    await useSdkSessionStore
                        .getState()
                        .interrupt(transport, sessionId, false, expectedTurnId);
                } catch (failure) {
                    const stillSameTurn =
                        sessionTurnKey(
                            useSdkSessionStore.getState().sessions[sessionKey]?.snapshotMeta,
                        ) === pressedTurnKey;
                    // Keep the stop state so Force stop stays reachable for this turn.
                    if (stillSameTurn) {
                        sessionUi.setComposerError(sessionKey, errorMessage(failure));
                    }
                }
            } else if (liveMode === "force-stop") {
                sessionUi.setComposerError(sessionKey, null);
                sessionUi.updateStop(sessionKey, (current) => ({
                    ...current,
                    forceSentTurnKey: pressedTurnKey,
                }));
                try {
                    await useSdkSessionStore
                        .getState()
                        .interrupt(transport, sessionId, true, expectedTurnId);
                } catch (failure) {
                    sessionUi.updateStop(sessionKey, (current) =>
                        current.forceSentTurnKey === pressedTurnKey
                            ? { ...current, forceSentTurnKey: null }
                            : current,
                    );
                    const stillSameTurn =
                        sessionTurnKey(
                            useSdkSessionStore.getState().sessions[sessionKey]?.snapshotMeta,
                        ) === pressedTurnKey;
                    if (stillSameTurn) {
                        sessionUi.setComposerError(sessionKey, errorMessage(failure));
                    }
                }
            }
        },
        [transport, sessionKey, sessionId],
    );

    const handleSetConfig = useCallback(
        (patch: MobileConfigPatch) => {
            if (!transport) return;
            setOptionsError(null);
            useSdkSessionStore
                .getState()
                .setConfig(transport, { sessionId, ...patch })
                .catch((failure: unknown) => setOptionsError(errorMessage(failure)));
        },
        [transport, sessionId],
    );

    const handleSetNotifications = useCallback(
        (notifications: ChatNotifications | null) => {
            if (!transport) return;
            setOptionsError(null);
            const payload: SessionSetNotificationsPayload = { sessionId, notifications };
            // The new value arrives with the chat's task or project.
            transport
                .sendRequest(MSG.SESSION_SET_NOTIFICATIONS, payload)
                .catch((failure: unknown) =>
                    setOptionsError(
                        isUnsupportedRequest(failure)
                            ? "Update Taskflow on this machine to use this."
                            : errorMessage(failure),
                    ),
                );
        },
        [transport, sessionId],
    );

    const handleSelect = useCallback(
        (action: SessionMenuAction) => {
            if (action === "chats") {
                onChats?.();
                return;
            }
            if (action === "options") {
                if (!canControlLive) return;
                Keyboard.dismiss();
                setOptionsError(null);
                setOptionsOpen(true);
                return;
            }
            if (action.startsWith("stop:")) {
                void pressStop(action.slice("stop:".length));
                return;
            }
            if (action === "close" && transport && ref) {
                confirmAndCloseSession({
                    transport,
                    sessionId,
                    label: ref.label,
                    interrupted: ref.state === "interrupted",
                    refreshTasks,
                    onClosed: props.onClosed,
                });
            }
        },
        [
            onChats,
            canControlLive,
            pressStop,
            transport,
            ref,
            sessionId,
            refreshTasks,
            props.onClosed,
        ],
    );

    if (!transport || ref?.mode !== "sdk") return null;

    return (
        <>
            <GlassMenuButton
                accessibilityLabel="Session actions"
                color={theme.foreground}
                options={options}
                dismissKey={`${sessionKey ?? ""}:${props.dismissKey ?? ""}`}
                onBeforeOpen={refreshStopClock}
                onSelect={handleSelect}
            />
            {canControlLive ? (
                <SessionOptionsSheet
                    visible={optionsOpen}
                    disabled={closed}
                    config={meta?.config}
                    configOptions={configOptions}
                    modelsLoading={modelsLoading}
                    modelsError={modelsError}
                    notifications={ref.notifications ?? null}
                    error={optionsError}
                    onRetryModels={retryModels}
                    onSetConfig={handleSetConfig}
                    onSetNotifications={handleSetNotifications}
                    onClose={() => setOptionsOpen(false)}
                />
            ) : null}
        </>
    );
}
