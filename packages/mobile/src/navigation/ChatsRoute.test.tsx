import { afterEach, describe, expect, mock, test } from "bun:test";

import { act, createElement, createRoot } from "../lib/test-react";
import type { RootScreenProps } from "./types";
import { workspaceTarget } from "./workspace-target";

type Props = RootScreenProps<"Chats">;

let width = 500;
let focused = true;
let restored: (sessionId: string) => void = () => {};

await mock.module("react-native", () => ({ useWindowDimensions: () => ({ width, height: 900 }) }));
await mock.module("@react-navigation/native", () => ({
    CommonActions: { reset: (state: unknown) => ({ type: "RESET", payload: state }) },
    useIsFocused: () => focused,
}));
await mock.module("../chats/ChatsScreen", () => ({
    ChatsScreen: (props: { onRestored: (sessionId: string) => void }) => {
        restored = props.onRestored;
        return null;
    },
}));

let listed = { initialLoaded: true, tasks: [{ id: "t1" }], projects: [{ id: "p1" }] };
await mock.module("@taskflow/mobile-core", () => ({
    useMobileStore: <T,>(select: (state: typeof listed) => T): T => select(listed),
}));

const { ChatsRoute } = await import("./ChatsRoute");

const route: Props["route"] = {
    key: "chats",
    name: "Chats",
    params: { owner: { taskId: "t1" }, title: "Task" },
};
const HOME = { key: "home", name: "Home" };
const CHAT_A = { key: "a", name: "Session", params: { sessionId: "a" } };
const PAIR = { key: "pair", name: "Pair" };

let unmount = () => {};
afterEach(() => {
    unmount();
    unmount = () => {};
    workspaceTarget.clear();
    width = 500;
    focused = true;
    listed = { initialLoaded: true, tasks: [{ id: "t1" }], projects: [{ id: "p1" }] };
});

function mountRoute(above: { key: string; name: string }[] = []) {
    let popped = 0;
    let wentBack = 0;
    let dispatched = 0;
    focused = above.length === 0;
    const navigation = {
        getState: () => ({ routes: [HOME, CHAT_A, route, ...above] }),
        isFocused: () => focused,
        popToTop: () => {
            popped += 1;
        },
        goBack: () => {
            wentBack += 1;
        },
        dispatch: () => {
            dispatched += 1;
        },
    } as unknown as Props["navigation"];
    const root = createRoot(document.createElement("div"));
    const render = () => act(() => root.render(createElement(ChatsRoute, { navigation, route })));
    unmount = () => act(() => root.unmount());
    render();
    return {
        popped: () => popped,
        dispatched: () => dispatched,
        wentBack: () => wentBack,
        update(next: typeof listed) {
            listed = next;
            render();
        },
        resize(next: number) {
            width = next;
            render();
        },
        focus(next: boolean) {
            focused = next;
            render();
        },
        leave() {
            focused = false;
            unmount();
            unmount = () => {};
        },
    };
}

describe("ChatsRoute", () => {
    test("goes back when its task is archived or deleted elsewhere", () => {
        const screen = mountRoute();
        expect(screen.wentBack()).toBe(0);
        screen.update({ initialLoaded: true, tasks: [], projects: [{ id: "p1" }] });
        expect(screen.wentBack()).toBe(1);
    });

    test("stays while a new connection loads the tasks", () => {
        const screen = mountRoute();
        screen.update({ initialLoaded: false, tasks: [], projects: [] });
        expect(screen.wentBack()).toBe(0);
    });

    test("goes back only once a screen on top of it has gone", () => {
        const screen = mountRoute([PAIR]);
        screen.update({ initialLoaded: true, tasks: [], projects: [{ id: "p1" }] });
        expect(screen.wentBack()).toBe(0);
        screen.focus(true);
        expect(screen.wentBack()).toBe(1);
    });

    test("becomes the panel beside its chat when the window widens", () => {
        const screen = mountRoute();
        screen.resize(900);
        expect(screen.popped()).toBe(1);
        expect(workspaceTarget.take()).toMatchObject({
            workspaceId: "t1",
            sessionId: "a",
            chats: true,
        });
    });

    test("leaves a screen on top of it alone, and hands over once that one has gone", () => {
        const screen = mountRoute([PAIR]);
        screen.resize(900);
        expect(screen.popped()).toBe(0);
        expect(workspaceTarget.take()).toBeNull();
        screen.focus(true);
        expect(screen.popped()).toBe(1);
        expect(workspaceTarget.take()?.workspaceId).toBe("t1");
    });

    test("selects a chat that comes back after the panel took over", () => {
        const screen = mountRoute();
        screen.resize(900);
        workspaceTarget.take();
        screen.leave();
        restored("b");
        expect(screen.dispatched()).toBe(0);
        expect(workspaceTarget.take()).toMatchObject({
            workspaceId: "t1",
            sessionId: "b",
            restored: true,
        });
    });

    test("opens a restored chat only while it is on top", () => {
        const screen = mountRoute();
        restored("b");
        expect(screen.dispatched()).toBe(1);
        screen.leave();
        restored("c");
        expect(screen.dispatched()).toBe(1);
        expect(workspaceTarget.take()).toBeNull();
    });
});
