import {
    CommonActions,
    type NavigationAction,
    type NavigationState,
} from "@react-navigation/native";
import { useMobileStore } from "@taskflow/mobile-core";

import { findSessionContext } from "../lib/session-lookup";
import { sessionOpenAction, stackBelowRestored } from "../lib/session-nav";

/** A screen's `navigation` or the container's ref: both open sessions in the root stack. */
interface RootNavigator {
    getState(): Pick<NavigationState, "routes"> | undefined;
    dispatch(action: NavigationAction): void;
}

function routeSessionId(params: unknown): string | undefined {
    if (typeof params !== "object" || params === null || !("sessionId" in params)) return undefined;
    return typeof params.sessionId === "string" ? params.sessionId : undefined;
}

function stackOf(state: Pick<NavigationState, "routes">) {
    return state.routes.map((route) => ({
        name: route.name,
        sessionId: routeSessionId(route.params),
        route,
    }));
}

/** Existing screens for a reset: they keep their keys, so their state survives it. */
function keepRoutes(routes: readonly NavigationState["routes"][number][]) {
    return routes.map(({ key, name, params }) => ({ key, name, params }));
}

/** Replaces the Chats screen on top with the chat restored from it. */
export function openRestoredSession(navigation: RootNavigator, sessionId: string): void {
    const state = navigation.getState();
    if (!state) return;
    const below = keepRoutes(
        stackBelowRestored(stackOf(state), sessionId).map(({ route }) => route),
    );
    navigation.dispatch(
        CommonActions.reset({
            index: below.length,
            routes: [...below, { name: "Session", params: { sessionId } }],
        }),
    );
}

/** Leaves the Chats screen on top for a chat that was open: Back to its own screen keeps its place. */
export function openListedSession(navigation: RootNavigator, sessionId: string): void {
    const below = navigation.getState()?.routes.at(-2);
    if (below?.name === "Session" && routeSessionId(below.params) === sessionId) {
        navigation.dispatch(CommonActions.goBack());
        return;
    }
    openRestoredSession(navigation, sessionId);
}

/**
 * Takes a closed chat's screen out of the stack: Back when it is on top, else without a change on
 * screen. Stays when the chat has been restored meanwhile.
 */
export function leaveClosedSession(
    navigation: RootNavigator,
    routeKey: string,
    sessionId: string,
): void {
    if (findSessionContext(useMobileStore.getState(), sessionId)) return;
    const state = navigation.getState();
    if (!state) return;
    const routes = keepRoutes(state.routes.filter((route) => route.key !== routeKey));
    if (routes.length === 0 || routes.length === state.routes.length) return;
    if (state.routes.at(-1)?.key === routeKey) navigation.dispatch(CommonActions.goBack());
    else navigation.dispatch(CommonActions.reset({ index: routes.length - 1, routes }));
}

/**
 * The one way to open a session (sidebar rows, tabs, alerts). When the top route already shows it,
 * only the request focus changes. Otherwise the stack becomes the sidebar plus that session, so
 * Back always returns to the sidebar, whatever screen was open. The sidebar route keeps its key,
 * so its selection and scroll position survive.
 */
export function openSession(
    navigation: RootNavigator,
    sessionId: string,
    requestId?: string,
): void {
    const state = navigation.getState();
    if (!state) return;
    if (sessionOpenAction(stackOf(state), sessionId) === "none") {
        navigation.dispatch(CommonActions.setParams({ requestId }));
        return;
    }
    const home = state.routes[0];
    navigation.dispatch(
        CommonActions.reset({
            index: 1,
            routes: [
                home ? { key: home.key, name: home.name } : { name: "Home" },
                { name: "Session", params: { sessionId, requestId } },
            ],
        }),
    );
}
