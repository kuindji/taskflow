import {
    isOpenSecretRequest,
    type SdkSecretRequestItem,
    type SdkStreamEvent,
} from "@taskflow/shared";

/** Per chat. Each may turn into an open card again, so answers on their way count, too. */
export const MAX_UNSETTLED_SECRET_REQUESTS = 5;

/** Open, or with an answer that hasn't reached the agent yet. */
export function isUnsettledSecretRequest(item: SdkSecretRequestItem): boolean {
    return isOpenSecretRequest(item) || item.delivery === "queued" || item.delivery === "sending";
}

/** The transcript line that saves a request as it is now. */
export function secretRequestRecord(item: SdkSecretRequestItem): string {
    return JSON.stringify({
        v: 1,
        timestamp: new Date().toISOString(),
        event: { type: "item.upsert", item },
    });
}

/** The request a transcript line saves, or null for any other line. */
export function readSecretRequestRecord(line: string | Buffer): SdkSecretRequestItem | null {
    if (!line.includes('"secret_request"')) return null;
    try {
        const { event } = JSON.parse(line.toString()) as { event?: SdkStreamEvent };
        if (event?.type !== "item.upsert" || event.item.kind !== "secret_request") return null;
        return event.item;
    } catch {
        return null;
    }
}

/**
 * The lines to add when a closed chat comes back: its cards were closed with it, except for an
 * answer the agent may not have.
 */
export function settleSecretRequests(lines: string[]): string[] {
    const unsettled = new Map<string, SdkSecretRequestItem>();
    for (const line of lines) {
        const item = readSecretRequestRecord(line);
        if (!item) continue;
        if (isUnsettledSecretRequest(item)) unsettled.set(item.id, item);
        else unsettled.delete(item.id);
    }
    return [...unsettled.values()]
        .filter((item) => item.delivery !== "unconfirmed")
        .map((item) =>
            secretRequestRecord(
                item.status === "pending"
                    ? { ...item, status: "cancelled" }
                    : { ...item, delivery: "unconfirmed" },
            ),
        );
}
