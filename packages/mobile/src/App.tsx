import { useCallback, useEffect, useMemo, useState } from "react";
import { MSG, type Task } from "@taskflow/shared";
import { useSdkSessionStore, type SdkTransport } from "@taskflow/session-ui";
import {
    extractPairCodeFromHash,
    MobileClient,
    type MobileConnectionStatus,
} from "./lib/mobile-client";
import { useMobileStore } from "./store/mobile-store";
import {
    MOBILE_BACKEND_ID,
    forgetExitedSdkSession,
    pruneSdkSessions,
} from "./lib/sdk-session-cache";
import { PairScreen } from "./screens/PairScreen";
import { HomeScreen } from "./screens/HomeScreen";
import { WorkspaceScreen } from "./screens/WorkspaceScreen";

type MobileRoute =
    | { screen: "home" }
    | { screen: "task"; id: string; sessionId?: string }
    | { screen: "project"; id: string; sessionId?: string };

function parseRouteFromPathname(pathname: string): MobileRoute {
    const taskMatch = /^\/mobile\/tasks\/([^/]+)\/?$/.exec(pathname);
    if (taskMatch) {
        return { screen: "task", id: decodeURIComponent(taskMatch[1]) };
    }
    const projectMatch = /^\/mobile\/projects\/([^/]+)\/?$/.exec(pathname);
    if (projectMatch) {
        return { screen: "project", id: decodeURIComponent(projectMatch[1]) };
    }
    return { screen: "home" };
}

function routeToPath(route: MobileRoute): string {
    if (route.screen === "task") {
        return `/mobile/tasks/${encodeURIComponent(route.id)}`;
    }
    if (route.screen === "project") {
        return `/mobile/projects/${encodeURIComponent(route.id)}`;
    }
    return "/mobile/";
}

export interface AppProps {
    client?: MobileClient;
}

/** Loads tasks and projects, then drops cached transcripts of sessions that went away. */
async function loadAndPrune(transport: SdkTransport): Promise<void> {
    await useMobileStore.getState().loadInitialData(transport);
    const { initialLoaded, loadError, tasks, projects } = useMobileStore.getState();
    if (initialLoaded && !loadError) pruneSdkSessions(tasks, projects);
}

export function App({ client: injectedClient }: AppProps = {}) {
    const client = useMemo(() => injectedClient ?? new MobileClient(), [injectedClient]);

    const [forcePairMode, setForcePairMode] = useState<boolean>(() => {
        if (typeof window === "undefined") return false;
        return extractPairCodeFromHash(window.location.hash) !== null;
    });
    const [connectionStatus, setConnectionStatus] = useState<MobileConnectionStatus>(() =>
        client.getStatus(),
    );
    const [route, setRoute] = useState<MobileRoute>(() =>
        typeof window !== "undefined"
            ? parseRouteFromPathname(window.location.pathname)
            : { screen: "home" },
    );

    const initialLoaded = useMobileStore((s) => s.initialLoaded);
    const loading = useMobileStore((s) => s.loading);
    const loadError = useMobileStore((s) => s.loadError);

    useEffect(() => {
        const unsubStatus = client.subscribeStatus((status) => {
            setConnectionStatus(status);
            if (status === "unauthorized") {
                useMobileStore.getState().reset();
                useSdkSessionStore.getState().clearBackend(MOBILE_BACKEND_ID);
                setRoute({ screen: "home" });
            }
        });
        const unsubEvents = client.subscribeEvents((event) => {
            const store = useMobileStore.getState();
            const isUnseenActiveParentRestore =
                event.type === MSG.TASK_UPDATED &&
                typeof event.payload === "object" &&
                event.payload !== null &&
                typeof (event.payload as Task).id === "string" &&
                !(event.payload as Task).parentId &&
                (event.payload as Task).status === "active" &&
                store.initialLoaded &&
                !store.tasks.some((t) => t.id === (event.payload as Task).id);

            store.applyEvent(event);
            forgetExitedSdkSession(event);

            if (isUnseenActiveParentRestore) {
                // Parent was restored from archive: fetch active tasks once to load restored subtasks.
                void store.refreshTasks(client);
            }
        });
        const unsubReconnect = client.onReconnect(() => {
            void loadAndPrune(client);
        });

        if (!forcePairMode && client.getToken()) {
            client.connect();
        }

        return () => {
            unsubStatus();
            unsubEvents();
            unsubReconnect();
            if (!injectedClient) {
                client.disconnect();
            }
        };
    }, [client, forcePairMode, injectedClient]);

    useEffect(() => {
        if (connectionStatus === "connected" && !initialLoaded && !loading && !loadError) {
            void loadAndPrune(client);
        }
    }, [connectionStatus, initialLoaded, loading, loadError, client]);

    useEffect(() => {
        if (typeof window === "undefined") return;
        const onPopState = () => {
            setRoute(parseRouteFromPathname(window.location.pathname));
        };
        window.addEventListener("popstate", onPopState);
        return () => window.removeEventListener("popstate", onPopState);
    }, []);

    const navigate = useCallback((nextRoute: MobileRoute) => {
        setRoute(nextRoute);
        if (typeof window !== "undefined") {
            const nextPath = routeToPath(nextRoute);
            if (window.location.pathname !== nextPath) {
                window.history.pushState(null, "", nextPath);
            }
        }
    }, []);

    const handlePaired = useCallback(
        (token: string) => {
            client.setToken(token);
            setForcePairMode(false);
            client.connect();
            navigate({ screen: "home" });
        },
        [client, navigate],
    );

    const handleSignOut = useCallback(() => {
        void client.logout().then(() => {
            useMobileStore.getState().reset();
            useSdkSessionStore.getState().clearBackend(MOBILE_BACKEND_ID);
            navigate({ screen: "home" });
        });
    }, [client, navigate]);

    if (forcePairMode || connectionStatus === "unauthorized") {
        return <PairScreen onPaired={handlePaired} />;
    }

    if (route.screen === "task") {
        return (
            <WorkspaceScreen
                transport={client}
                connectionStatus={connectionStatus}
                target={{ kind: "task", id: route.id }}
                initialSessionId={route.sessionId}
                onBack={() => navigate({ screen: "home" })}
            />
        );
    }

    if (route.screen === "project") {
        return (
            <WorkspaceScreen
                transport={client}
                connectionStatus={connectionStatus}
                target={{ kind: "project", id: route.id }}
                initialSessionId={route.sessionId}
                onBack={() => navigate({ screen: "home" })}
            />
        );
    }

    return (
        <HomeScreen
            transport={client}
            connectionStatus={connectionStatus}
            onOpenTask={(id, sessionId) => navigate({ screen: "task", id, sessionId })}
            onOpenProject={(id, sessionId) => navigate({ screen: "project", id, sessionId })}
            onSignOut={handleSignOut}
        />
    );
}
