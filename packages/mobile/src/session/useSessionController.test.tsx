import { useMobileStore } from "@taskflow/mobile-core";
import type { SdkTransport } from "@taskflow/session-ui/core";
import type { Project, SessionRef, Task } from "@taskflow/shared";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { useEffect } from "react";

import { act, createElement, createRoot } from "../lib/test-react";
import type { SessionActions } from "./SessionContexts";

/** The window, the screens in the root stack, and what was done to them. */
const device = {
    width: 390,
    routes: [] as { key: string; name: string; params?: object }[],
    actions: [] as unknown[],
    alerts: [] as string[],
};
await mock.module("react-native", () => ({
    Alert: { alert: (title: string, text: string) => device.alerts.push(`${title}: ${text}`) },
    Dimensions: { get: () => ({ width: device.width, height: 900 }) },
}));
await mock.module("@react-navigation/native", () => ({
    CommonActions: {
        reset: (payload: unknown) => ({ type: "RESET", payload }),
        setParams: (payload: unknown) => ({ type: "SET_PARAMS", payload }),
    },
    StackActions: { popToTop: () => ({ type: "POP_TO_TOP" }) },
    createNavigationContainerRef: () => ({
        isReady: () => true,
        getRootState: () => ({ routes: device.routes }),
        dispatch: (action: unknown) => device.actions.push(action),
    }),
}));

const { workspaceTarget } = await import("../navigation/workspace-target");
const { useSessionController } = await import("./useSessionController");

const HOME = { key: "home", name: "Home" };
const CHAT = { key: "chat", name: "Session", params: { sessionId: "s1" } };

beforeEach(() => {
    device.routes = [HOME];
    device.actions = [];
    device.alerts = [];
});
afterEach(() => {
    workspaceTarget.clear();
    useMobileStore.getState().reset();
});

test("an answer sent twice before a render goes out once", async () => {
    const answer = Promise.withResolvers<unknown>();
    let sent = 0;
    const transport: SdkTransport = {
        sendRequest: async <TRes,>() => {
            sent += 1;
            return (await answer.promise) as TRes;
        },
        subscribeEvents: () => () => {},
    };
    const shown: SessionActions[] = [];
    function Probe() {
        const { actions } = useSessionController("b1:s1", "s1", transport, false);
        useEffect(() => {
            shown.push(actions);
        }, [actions]);
        return null;
    }
    const respond = async () => shown.at(-1)?.respondInput("r1", { q: "yes" });
    const root = createRoot(document.createElement("div"));
    act(() => root.render(createElement(Probe)));
    await act(async () => {
        const both = [respond(), respond()];
        answer.resolve({});
        await Promise.all(both);
    });
    expect(sent).toBe(1);
    // It can be sent again once the first try is over.
    await act(respond);
    expect(sent).toBe(2);
    act(() => root.unmount());
});

const idle: SdkTransport = {
    sendRequest: () => new Promise(() => {}),
    subscribeEvents: () => () => {},
};

/** The opener the chat `s1` has for another chat. */
function openerFor(sessionId: string, readOnly = false): (() => void) | null {
    const shown: SessionActions[] = [];
    function Probe() {
        const { actions } = useSessionController("b1:s1", "s1", idle, readOnly);
        useEffect(() => {
            shown.push(actions);
        }, [actions]);
        return null;
    }
    const root = createRoot(document.createElement("div"));
    act(() => root.render(createElement(Probe)));
    const open = shown.at(-1)?.chatOpener(sessionId) ?? null;
    act(() => root.unmount());
    return open;
}

const chat = (id: string): SessionRef => ({
    id,
    type: "codex",
    mode: "sdk",
    label: id,
    createdAt: "2026-12-25T00:00:00Z",
});
const project: Project = {
    id: "p1",
    name: "Taskflow",
    path: "/tmp/tf",
    sessions: [chat("s1"), chat("s2")],
    attributes: [],
    createdAt: "2026-12-25T00:00:00Z",
};

test("a sender's chat has no opener in a saved transcript, or once it is closed", () => {
    useMobileStore.setState({ projects: [project] });
    expect(openerFor("s2")).not.toBeNull();
    expect(openerFor("s2", true)).toBeNull();
    expect(openerFor("gone")).toBeNull();
});

test("on a narrow window a sender's chat opens as a screen", () => {
    device.width = 390;
    device.routes = [HOME, CHAT];
    useMobileStore.setState({ projects: [project] });
    openerFor("s2")?.();
    expect(device.actions).toMatchObject([
        {
            type: "RESET",
            payload: { index: 1, routes: [HOME, { name: "Session", params: { sessionId: "s2" } }] },
        },
    ]);
    expect(workspaceTarget.take()?.reveal).toBe(false);
});

test("on a regular window a sender's chat becomes the sidebar's selection", () => {
    device.width = 1300;
    useMobileStore.setState({ projects: [project] });
    openerFor("s2")?.();
    expect(device.actions).toEqual([]);
    expect(workspaceTarget.take()).toEqual({
        workspaceId: "project:p1",
        sessionId: "s2",
        requestId: null,
        reveal: true,
    });
});

test("a chat of a subtask, which the sidebar doesn't list, says so", () => {
    const task = (id: string, parentId?: string): Task => ({
        id,
        projectId: "p1",
        parentId,
        title: id,
        description: "",
        notes: "",
        worktree: { enabled: false, path: null, branch: null, pr: null },
        sessions: parentId ? [chat("s2")] : [],
        attributes: [],
        createdAt: "2026-12-25T00:00:00Z",
        status: "active",
        archivedAt: null,
        pinned: false,
    });
    useMobileStore.setState({
        projects: [{ ...project, sessions: [chat("s1")] }],
        tasks: [task("t1"), task("t2", "t1")],
    });
    openerFor("s2")?.();
    expect(device.actions).toEqual([]);
    expect(device.alerts).toHaveLength(1);
});
