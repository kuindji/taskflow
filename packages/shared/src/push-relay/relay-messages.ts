import { APNS_UNREACHABLE } from "./apns-answer";

/** What the relay says for itself. The rest of its messages come from `apns-answer.ts`. */
export const RELAY_MESSAGES = {
    problem: "Taskflow's notification service has a problem.",
    badTicket: "The relay refused the ticket.",
    tooMany: "Too many notifications at once.",
} as const;

const KNOWN: ReadonlySet<string> = new Set([
    ...Object.values(RELAY_MESSAGES),
    APNS_UNREACHABLE.message,
]);

/** False for a text of someone else, which could repeat a ticket or anything else it was sent. */
export function isRelayMessage(message: string): boolean {
    return (
        KNOWN.has(message) ||
        /^Apple refused the notification: ([A-Za-z]{1,40}|HTTP \d{3})$/.test(message)
    );
}
