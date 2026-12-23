import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Notification } from "@taskflow/shared";
import type { Scoped } from "@/lib/backend-scope";
import { useNotificationStore } from "@/stores/notification-store";
import NotificationPopover from "./NotificationPopover";

// @ts-expect-error react act env flag, no upstream type for this global
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
    act(() => useNotificationStore.setState({ notifications: [] }));
});

test("shows a notification of a Master chat and opens it", () => {
    const notification: Scoped<Notification> = {
        id: "restart-1",
        projectId: "",
        sessionId: "s1",
        message: "Couldn't resume 1 chat after the restart: Notes.",
        read: true,
        createdAt: new Date().toISOString(),
        backendId: "local",
    };
    useNotificationStore.setState({ notifications: [notification] });
    const opened: string[] = [];
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
        act(() => root.unmount());
        container.remove();
    });
    act(() =>
        root.render(
            <NotificationPopover
                open
                onOpenChange={() => {}}
                onNavigate={(n) => opened.push(n.sessionId)}>
                <button type="button">Notifications</button>
            </NotificationPopover>,
        ),
    );
    expect(document.body.textContent).toContain(notification.message);
    expect(document.body.textContent).toContain("Master Workspace ·");
    const open = document.querySelector<HTMLElement>('[aria-label="Go to session"]');
    act(() => open?.click());
    expect(opened).toEqual(["s1"]);
});
