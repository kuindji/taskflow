import {
    CommonActions,
    type NavigationAction,
    type NavigationState,
} from "@react-navigation/native";

import { sessionOpenAction, type StackRoute } from "../lib/session-nav";

/** A screen's `navigation` or the container's ref: both open sessions in the root stack. */
interface RootNavigator {
    getState(): Pick<NavigationState, "routes"> | undefined;
    dispatch(action: NavigationAction): void;
}

function routeSessionId(params: unknown): string | undefined {
    if (typeof params !== "object" || params === null || !("sessionId" in params)) return undefined;
    return typeof params.sessionId === "string" ? params.sessionId : undefined;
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
    const stack: StackRoute[] = state.routes.map((route) => ({
        name: route.name,
        sessionId: routeSessionId(route.params),
    }));
    if (sessionOpenAction(stack, sessionId) === "none") {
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
