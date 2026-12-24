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

const chat = (id: string, label: string) => ({ id, label, type: "claude", mode: "sdk" }) as const;

afterEach(() => {
    alertCalls.length = 0;
});

describe("close-session", () => {
    test("says what closing a chat does", () => {
        expect(closeSessionAlertCopy(chat("s1", "Claude"), true)).toEqual({
            title: "Close Claude?",
            message: "This stops the agent. You can restore the chat from Chats for 30 days.",
        });
        const interrupted = { ...chat("s1", "  "), state: "interrupted" } as const;
        expect(closeSessionAlertCopy(interrupted, true)).toEqual({
            title: "Close this session?",
            message: "You can restore it from Chats for 30 days.",
        });
    });

    test("says what closing a terminal does", () => {
        const agent = { type: "claude", label: "fix login", mode: "cli" } as const;
        const message = (session: Parameters<typeof closeSessionAlertCopy>[0], restorable = true) =>
            closeSessionAlertCopy(session, restorable).message;
        expect(closeSessionAlertCopy({ ...agent, messaged: true }, true)).toEqual({
            title: "Close fix login?",
            message: "This stops Claude. You can restore the chat from Chats for 30 days.",
        });
        // Older sessions don't say whether anything was sent.
        expect(message(agent)).toContain("30 days");
        expect(message({ ...agent, messaged: false })).toBe("This stops Claude.");
        expect(message({ ...agent, state: "interrupted" })).toBe(
            "You can restore it from Chats for 30 days.",
        );
        const shell = { type: "shell", label: "zsh", mode: "cli" } as const;
        expect(message(shell)).toBe("This stops the shell and anything running in it.");
        expect(message({ ...shell, state: "interrupted" })).toBeUndefined();
        expect(message({ ...agent, messaged: true }, false)).toBe(
            "This stops Claude. The master workspace keeps no closed chats, so you can't restore it.",
        );
        expect(message({ ...agent, messaged: false }, false)).toBe("This stops Claude.");
    });

    test("says a master chat can't be restored", () => {
        const session = chat("s1", "Claude");
        expect(closeSessionAlertCopy(session, false)).toEqual({
            title: "Close Claude?",
            message:
                "This stops the agent. The master workspace keeps no closed chats, so you can't restore it.",
        });
        expect(closeSessionAlertCopy({ ...session, state: "interrupted" }, false).message).toBe(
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
        const closing = { transport, session: chat("s1", "Claude"), restorable: true };
        let endRefresh: () => void = () => {};
        const refreshing = new Promise<void>((resolve) => {
            const first = executeCloseSession({
                ...closing,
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
        expect(await executeCloseSession({ ...closing, refreshTasks: async () => {} })).toBe(true);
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
            session: chat("s1", "Claude"),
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
            session: chat("s1", "Claude"),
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
                session: chat("s2", "Codex"),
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
                session: chat("s2", "Codex"),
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
            session: chat("s3", "Codex"),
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
