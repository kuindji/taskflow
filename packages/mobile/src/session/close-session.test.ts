import { afterEach, describe, expect, mock, test } from "bun:test";
import type { SdkTransport } from "@taskflow/session-ui/core";
import { MSG } from "@taskflow/shared";

interface AlertCall {
    title: string;
    message?: string;
    buttons?: { text: string; style?: string; onPress?: () => void }[];
}

const alertCalls: AlertCall[] = [];

await mock.module("react-native", () => ({
    Alert: {
        alert: (
            title: string,
            message?: string,
            buttons?: { text: string; style?: string; onPress?: () => void }[],
        ) => {
            alertCalls.push({ title, message, buttons });
        },
    },
}));

const { closeSessionAlertCopy, confirmAndCloseSession, executeCloseSession } =
    await import("./close-session");

afterEach(() => {
    alertCalls.length = 0;
});

describe("close-session", () => {
    test("formats alert copy for live and interrupted sessions", () => {
        expect(closeSessionAlertCopy("Claude", false, true)).toEqual({
            title: "Close Claude?",
            message: "This stops the agent. You can restore the chat from Chats for 30 days.",
        });
        expect(closeSessionAlertCopy("  ", true, true)).toEqual({
            title: "Close this session?",
            message: "You can restore it from Chats for 30 days.",
        });
    });

    test("says a master chat can't be restored", () => {
        expect(closeSessionAlertCopy("Claude", false, false)).toEqual({
            title: "Close Claude?",
            message:
                "This stops the agent. The master workspace keeps no closed chats, so you can't restore it.",
        });
        expect(closeSessionAlertCopy("Claude", true, false).message).toBe(
            "The master workspace keeps no closed chats, so you can't restore it.",
        );
    });

    test("closes a chat again that was restored before the first close's refresh ended", async () => {
        const requests: string[] = [];
        const transport: SdkTransport = {
            sendRequest: async <TRes>(type: string) => {
                requests.push(type);
                return {} as TRes;
            },
            subscribeEvents: () => () => {},
        };
        const chat = {
            transport,
            sessionId: "s1",
            label: "Claude",
            interrupted: false,
            restorable: true,
        };
        let endRefresh: () => void = () => {};
        const refreshing = new Promise<void>((resolve) => {
            const first = executeCloseSession({
                ...chat,
                refreshTasks: () => {
                    resolve();
                    return new Promise((end) => {
                        endRefresh = end;
                    });
                },
            });
            void first;
        });
        await refreshing;
        expect(await executeCloseSession({ ...chat, refreshTasks: async () => {} })).toBe(true);
        endRefresh();
        expect(requests).toEqual([MSG.SESSION_CLOSE, MSG.SESSION_CLOSE]);
    });

    test("deduplicates concurrent close requests and refreshes tasks on success", async () => {
        let resolveClose: () => void = () => {};
        const requests: { type: string; payload: unknown }[] = [];
        let refreshes = 0;
        let closed = 0;

        const transport: SdkTransport = {
            sendRequest: <TRes>(type: string, payload: unknown) => {
                requests.push({ type, payload });
                return new Promise<TRes>((resolve) => {
                    resolveClose = () => resolve({} as TRes);
                });
            },
            subscribeEvents: () => () => {},
        };

        const first = executeCloseSession({
            transport,
            sessionId: "s1",
            label: "Claude",
            interrupted: false,
            restorable: true,
            refreshTasks: async () => {
                refreshes += 1;
            },
            onClosed: () => {
                closed += 1;
            },
        });
        const duplicate = executeCloseSession({
            transport,
            sessionId: "s1",
            label: "Claude",
            interrupted: false,
            restorable: true,
            refreshTasks: async () => {
                refreshes += 1;
            },
        });

        expect(await duplicate).toBe(false);
        expect(requests).toEqual([{ type: MSG.SESSION_CLOSE, payload: { sessionId: "s1" } }]);

        resolveClose();
        expect(await first).toBe(true);
        expect(refreshes).toBe(1);
        expect(closed).toBe(1);
    });

    test("surfaces close failures via onError or Alert", async () => {
        const errors: string[] = [];
        const transport: SdkTransport = {
            sendRequest: async () => {
                throw new Error("Only SDK sessions can be closed from mobile");
            },
            subscribeEvents: () => () => {},
        };

        expect(
            await executeCloseSession({
                transport,
                sessionId: "s2",
                label: "Codex",
                interrupted: false,
                restorable: true,
                refreshTasks: async () => {},
                onError: (msg) => errors.push(msg),
            }),
        ).toBe(false);
        expect(errors).toEqual(["Only SDK sessions can be closed from mobile"]);
        expect(alertCalls).toHaveLength(0);

        expect(
            await executeCloseSession({
                transport,
                sessionId: "s2",
                label: "Codex",
                interrupted: false,
                restorable: true,
                refreshTasks: async () => {},
            }),
        ).toBe(false);
        expect(alertCalls).toEqual([
            {
                title: "Couldn't close session",
                message: "Only SDK sessions can be closed from mobile",
                buttons: undefined,
            },
        ]);
    });

    test("confirmAndCloseSession invokes onConfirm and closes after destructive button press", async () => {
        let confirmed = 0;
        let closed = 0;
        const transport: SdkTransport = {
            sendRequest: async <TRes>() => ({}) as TRes,
            subscribeEvents: () => () => {},
        };

        confirmAndCloseSession({
            transport,
            sessionId: "s3",
            label: "Codex",
            interrupted: false,
            restorable: true,
            refreshTasks: async () => {},
            onConfirm: () => {
                confirmed += 1;
            },
            onClosed: () => {
                closed += 1;
            },
        });

        expect(alertCalls).toHaveLength(1);
        expect(alertCalls[0]?.title).toBe("Close Codex?");
        const destructive = alertCalls[0]?.buttons?.find((b) => b.style === "destructive");
        expect(destructive?.text).toBe("Close session");

        destructive?.onPress?.();
        await Promise.resolve();
        await Promise.resolve();
        expect(confirmed).toBe(1);
        expect(closed).toBe(1);
    });
});
