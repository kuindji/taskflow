import {
    alertTaskTitle,
    MASTER_WORKSPACE_TITLE,
    sessionAlertText,
    wantsSessionAlert,
    type PushTestResponse,
    type SdkPendingAttentionKind,
    type SessionAlertKind,
    type SessionOwnerRef,
    type SessionRef,
} from "@taskflow/shared";
import type { MobileAuthService, PushSendResult, PushTarget } from "../mobile-auth";
import type { SdkSessionManager } from "../sdk/sdk-session-manager";
import type { TaskStore } from "../task-store";
import type { ApnsClient, ApnsResult } from "./apns-client";
import { pushGroup, type PushContents } from "./push-envelope";
import type { PushKey, PushKeyStore } from "./push-key-store";
import type { RelayClient, RelayResult } from "./relay-client";

/** An answer or a look at the chat within this time makes the alert pointless. */
const REQUEST_DELAY_MS = 2_000;
const OUTCOME_DELAY_MS = 5_000;
const EXPIRY_MS = 60 * 60_000;

const TEST_TEXT = "Taskflow can reach this device.";
const TEST_COLLAPSE_ID = "taskflow-test";
const NO_ROUTE = "Open Taskflow on this device once, so it can receive notifications.";

/** Nothing here blocks the caller or fails it, except `sendTest`. */
export interface PushNotifier {
    requestOpened(
        sessionId: string,
        request: { requestId: string; kind: SdkPendingAttentionKind },
    ): void;
    outcomeUnseen(sessionId: string, outcome: string): void;
    sendTest(): Promise<PushTestResponse>;
    dispose(): void;
}

interface PushNotifierDeps {
    keyStore: Pick<PushKeyStore, "read">;
    client: Pick<ApnsClient, "send">;
    /** Sends for a computer without a key. */
    relay: Pick<RelayClient, "send">;
    auth: Pick<MobileAuthService, "pushTargets" | "notePushResult">;
    isMobileEnabled: () => boolean;
    isVisibleToMobile: (sessionId: string) => boolean;
    findSession: (
        sessionId: string,
    ) => Promise<{ session: SessionRef; owner: SessionOwnerRef } | null>;
    taskStore: Pick<TaskStore, "getTask" | "getProject">;
    chats: Pick<
        SdkSessionManager,
        "hasPendingRequest" | "isAnswerableByButton" | "isWaitingUnseen"
    >;
    /** Returns how to cancel it. */
    schedule?: (run: () => void, delayMs: number) => () => void;
    now?: () => number;
}

interface Alert {
    sessionId: string;
    kind: SessionAlertKind;
    /** What the tap finds, beside the chat. */
    about: { requestId: string } | { outcome: string };
    expiresAt: number;
}

/** What is read before a send. It can be a few milliseconds old when the send starts. */
interface Prepared {
    /** The error when the Keychain refused, for the phones that want the alert. */
    key: PushKey | Error | null;
    notifications: SessionRef["notifications"];
    text: string;
}

/** What a notification went out with. The ticket only when it went through the relay. */
interface SentTo {
    token: string;
    ticket?: string;
}

interface Notification extends PushContents {
    expiresAt: number;
}

function scheduleTimer(run: () => void, delayMs: number): () => void {
    const timer = setTimeout(run, delayMs);
    timer.unref();
    return () => clearTimeout(timer);
}

function errorOf(error: unknown): Error {
    return error instanceof Error ? error : new Error(String(error));
}

export function createPushNotifier({
    keyStore,
    client,
    relay,
    auth,
    isMobileEnabled,
    isVisibleToMobile,
    findSession,
    taskStore,
    chats,
    schedule = scheduleTimer,
    now = Date.now,
}: PushNotifierDeps): PushNotifier {
    let disposed = false;
    /** Cancels what waits for its delay or its retry. */
    const waiting = new Set<() => void>();
    /** The last outcome sent, or being sent, by chat and phone. */
    const sentOutcomes = new Map<string, Map<string, string>>();

    function later(run: () => void, delayMs: number): void {
        const cancel = schedule(() => {
            waiting.delete(cancel);
            run();
        }, delayMs);
        waiting.add(cancel);
    }

    /** False when this phone already got the outcome. A request is reported only once. */
    function claim({ sessionId, about }: Alert, phone: string): boolean {
        if (!("outcome" in about)) return true;
        for (const id of sentOutcomes.keys()) {
            if (id !== sessionId && !isVisibleToMobile(id)) sentOutcomes.delete(id);
        }
        const byPhone = sentOutcomes.get(sessionId) ?? new Map<string, string>();
        if (byPhone.get(phone) === about.outcome) return false;
        sentOutcomes.set(sessionId, byPhone.set(phone, about.outcome));
        return true;
    }

    function release({ sessionId, about }: Alert, phone: string): void {
        const byPhone = sentOutcomes.get(sessionId);
        if ("outcome" in about && byPhone?.get(phone) === about.outcome) byPhone.delete(phone);
    }

    function isCurrent({ sessionId, about, expiresAt }: Alert): boolean {
        return (
            !disposed &&
            now() < expiresAt &&
            isMobileEnabled() &&
            isVisibleToMobile(sessionId) &&
            ("outcome" in about
                ? chats.isWaitingUnseen(sessionId, about.outcome)
                : chats.hasPendingRequest(sessionId, about.requestId))
        );
    }

    function findTarget(phone: string): PushTarget | undefined {
        return auth.pushTargets().find((target) => target.mobileSessionId === phone);
    }

    /** The phone if it still wants the alert. Asked again right before a send. */
    function stillWanted(
        alert: Alert,
        phone: string,
        notifications: SessionRef["notifications"],
    ): PushTarget | null {
        if (!isCurrent(alert)) return null;
        const target = findTarget(phone);
        return target && wantsSessionAlert(target.alerts, notifications, alert.kind)
            ? target
            : null;
    }

    /** Null for a workspace the phone doesn't show: a subtask, or one that is gone. */
    async function workspaceTitle({
        taskId,
        projectId,
        master,
    }: SessionOwnerRef): Promise<string | null> {
        if (master) return MASTER_WORKSPACE_TITLE;
        if (taskId) {
            const task = await taskStore.getTask(taskId);
            return task?.status === "active" && !task.parentId ? alertTaskTitle(task) : null;
        }
        return projectId ? ((await taskStore.getProject(projectId))?.name ?? null) : null;
    }

    async function prepare({ sessionId, kind }: Alert, phones: string[]): Promise<Prepared | null> {
        const key = await keyStore.read().catch(errorOf);
        if (!key && !phones.some((phone) => findTarget(phone)?.registration.relay)) return null;
        const chat = await findSession(sessionId);
        const title = chat && (await workspaceTitle(chat.owner));
        if (!chat || title === null) return null;
        const { type, notifications } = chat.session;
        return {
            // Read again, as it can be saved or removed during the look-ups. Not after an error,
            // as the Keychain may ask the owner each time.
            key: key instanceof Error ? key : await keyStore.read().catch(errorOf),
            notifications,
            text: sessionAlertText(type, title, kind),
        };
    }

    /** Null without a route: no key here, and no ticket from the phone. */
    function routeTo(
        key: PushKey | null,
        { registration, groupKey }: PushTarget,
    ): {
        sentTo: SentTo;
        send(
            notification: Notification,
            findCurrent: () => PushTarget | null | undefined,
        ): Promise<ApnsResult | RelayResult>;
    } | null {
        const { relay: access, ...address } = registration;
        const { token } = address;
        if (key) {
            return {
                sentTo: { token },
                send: ({ thread, ...notification }, findCurrent) =>
                    client.send(
                        key,
                        { ...address, ...notification, collapseId: thread },
                        () => findCurrent()?.registration.token === token,
                    ),
            };
        }
        if (!access) return null;
        const { ticket } = access;
        return {
            sentTo: { token, ticket },
            send: ({ expiresAt, ...contents }, findCurrent) =>
                relay.send(
                    { access, contents, group: pushGroup(groupKey, contents.thread), expiresAt },
                    () => {
                        const current = findCurrent()?.registration;
                        return current?.token === token && current.relay?.ticket === ticket;
                    },
                ),
        };
    }

    async function note(phone: string, sentTo: SentTo, result: PushSendResult): Promise<void> {
        // The message never holds the token, the ticket or the text.
        if (!result.ok) console.warn("[push] A notification failed:", result.message);
        await auth.notePushResult(phone, sentTo, result);
    }

    async function sendTo(
        phone: string,
        alert: Alert,
        { key, notifications, text }: Prepared,
        isRetry: boolean,
    ): Promise<void> {
        const target = stillWanted(alert, phone, notifications);
        if (!target) return;
        if (key instanceof Error) {
            if (!claim(alert, phone)) return;
            const { token } = target.registration;
            await note(phone, { token }, { ok: false, reason: "failed", message: key.message });
            return;
        }
        const route = routeTo(key, target);
        if (!route || !claim(alert, phone)) return;
        const { sessionId, about, expiresAt } = alert;
        const result = await route.send(
            {
                text,
                thread: sessionId,
                data: { device: phone, sessionId, ...about },
                answerable:
                    "requestId" in about && chats.isAnswerableByButton(sessionId, about.requestId),
                expiresAt,
            },
            () => stillWanted(alert, phone, notifications),
        );
        if (!result.ok) {
            if (result.reason === "not-wanted") {
                release(alert, phone);
                return;
            }
            const retryAfterMs = "retryAfterMs" in result ? result.retryAfterMs : undefined;
            if (
                !isRetry &&
                !disposed &&
                retryAfterMs !== undefined &&
                now() + retryAfterMs < expiresAt
            ) {
                later(() => {
                    release(alert, phone);
                    deliver(alert, phone);
                }, retryAfterMs);
            }
        }
        await note(phone, route.sentTo, result);
    }

    /** To every phone that wants it, or once more to the one it failed for. */
    function deliver(alert: Alert, retryFor?: string): void {
        const fail = (error: unknown) =>
            console.warn("[push] Couldn't notify a phone:", errorOf(error).message);
        const run = async () => {
            if (!isCurrent(alert)) return;
            const phones = retryFor
                ? [retryFor]
                : auth.pushTargets().map((target) => target.mobileSessionId);
            if (!phones.some(findTarget)) return;
            const prepared = await prepare(alert, phones);
            if (!prepared) return;
            for (const phone of phones) {
                sendTo(phone, alert, prepared, retryFor !== undefined).catch(fail);
            }
        };
        run().catch(fail);
    }

    function announce(alert: Omit<Alert, "expiresAt">, delayMs: number): void {
        if (disposed) return;
        const dated = { ...alert, expiresAt: now() + EXPIRY_MS };
        later(() => deliver(dated), delayMs);
    }

    async function sendTestTo(
        key: PushKey | null,
        target: PushTarget,
    ): Promise<PushTestResponse["results"][number]> {
        const { mobileSessionId, deviceName } = target;
        const route = routeTo(key, target);
        if (!route) return { deviceName, ok: false, message: NO_ROUTE };
        const result = await route.send(
            {
                text: TEST_TEXT,
                thread: TEST_COLLAPSE_ID,
                data: { device: mobileSessionId },
                answerable: false,
                expiresAt: now() + EXPIRY_MS,
            },
            () => (disposed ? null : findTarget(mobileSessionId)),
        );
        if (!result.ok && result.reason === "not-wanted") {
            return { deviceName, ok: false, message: "It is no longer registered." };
        }
        await note(mobileSessionId, route.sentTo, result);
        return { deviceName, ok: result.ok, message: result.ok ? null : result.message };
    }

    return {
        requestOpened(sessionId, { requestId, kind }) {
            announce({ sessionId, kind, about: { requestId } }, REQUEST_DELAY_MS);
        },
        outcomeUnseen(sessionId, outcome) {
            announce({ sessionId, kind: "waiting", about: { outcome } }, OUTCOME_DELAY_MS);
        },
        async sendTest() {
            const key = await keyStore.read();
            const targets = auth.pushTargets();
            if (targets.length === 0) throw new Error("No phone is registered for notifications");
            return { results: await Promise.all(targets.map((t) => sendTestTo(key, t))) };
        },
        dispose() {
            disposed = true;
            for (const cancel of waiting) cancel();
            waiting.clear();
        },
    };
}
