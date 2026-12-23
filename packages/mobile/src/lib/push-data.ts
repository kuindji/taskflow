import type { PushAlertData } from "@taskflow/shared";

function field(value: unknown, key: string): unknown {
    return typeof value === "object" && value !== null
        ? (value as Record<string, unknown>)[key]
        : undefined;
}

const isOptionalString = (value: unknown): value is string | undefined =>
    value === undefined || typeof value === "string";

function asAlertData(value: unknown): PushAlertData | null {
    const device = field(value, "device");
    const sessionId = field(value, "sessionId");
    const requestId = field(value, "requestId");
    const outcome = field(value, "outcome");
    if (typeof device !== "string" || device === "") return null;
    if (!isOptionalString(sessionId) || !isOptionalString(requestId) || !isOptionalString(outcome))
        return null;
    return {
        device,
        ...(sessionId === undefined ? {} : { sessionId }),
        ...(requestId === undefined ? {} : { requestId }),
        ...(outcome === undefined ? {} : { outcome }),
    };
}

/**
 * What Taskflow put in a notification; null when it isn't one of ours. A push straight from Apple
 * has it in the raw payload: expo-notifications fills `content.data` only from Expo's own format.
 */
export function parsePushData(notification: unknown): PushAlertData | null {
    const request = field(notification, "request");
    const payload = field(field(request, "trigger"), "payload");
    const data = field(field(request, "content"), "data");
    return asAlertData(field(payload, "taskflow") ?? field(data, "taskflow"));
}
