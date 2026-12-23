import { MSG, type Notification, type WsEvent } from "@taskflow/shared";
import type { NotificationStore } from "./notification-store";

interface NotificationInput {
    /** Given when the same notification might be sent again: it is then saved and sent once. */
    id?: string;
    /** Empty for a Master chat. */
    projectId: string;
    sessionId: string;
    taskId?: string;
    message: string;
}

/** Saves a notification and tells the connected clients. */
async function notify(
    store: NotificationStore,
    broadcast: (event: WsEvent) => void,
    { id, projectId, sessionId, message, taskId }: NotificationInput,
): Promise<Notification> {
    const isKnown = id !== undefined && (await store.list()).some((known) => known.id === id);
    const notification = await store.create(projectId, sessionId, message, taskId, id);
    if (!isKnown) broadcast({ type: MSG.NOTIFICATION_CREATED, payload: { notification } });
    return notification;
}

export { notify };
export type { NotificationInput };
