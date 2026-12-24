import {
    isOpenSecretRequest,
    type SdkSecretAnswerItem,
    type SdkSecretRequestItem,
    type SecretRequestInput,
    type SecretRequestReply,
} from "@taskflow/shared";

/** On a card next to its title, with the note behind it. */
export const SECRET_ACCESS_LABEL = "Agent access for 24h";
export const SECRET_ACCESS_NOTE =
    "Kept out of the chat, in a private file this agent's commands can read for 24 hours";
export const SECRET_UNCONFIRMED_TEXT = "This may not have reached the agent.";

/** Tells cards apart. A key typed for a pending request must not outlive it, so not the id alone. */
export function secretCardKey(item: SdkSecretRequestItem): string {
    return `${item.id}:${item.status}`;
}

/** What was typed, by input key. */
export type SecretDraft = Readonly<Record<string, string>>;

/** A field may be called `constructor`, so a plain lookup isn't enough. */
export function typedSecret(draft: SecretDraft, key: string): string {
    return Object.hasOwn(draft, key) ? (draft[key] ?? "") : "";
}

/** The reply that saves what was typed, or null while a needed value is missing. */
export function secretSaveReply(
    inputs: readonly SecretRequestInput[],
    draft: SecretDraft,
): SecretRequestReply | null {
    const typed = inputs.filter(({ key }) => typedSecret(draft, key).trim() !== "");
    if (typed.length === 0) return null;
    if (inputs.some((input) => !input.optional && !typed.includes(input))) return null;
    return {
        type: "save",
        values: Object.fromEntries(typed.map(({ key }) => [key, typedSecret(draft, key)])),
    };
}

const ANSWERS: Record<SdkSecretAnswerItem["answer"], string> = {
    saved: "Saved",
    declined: "Declined",
};

/** How a request ended, or null in a live chat while its card is open. */
export function secretRequestOutcome(item: SdkSecretRequestItem, readOnly: boolean): string | null {
    if (!readOnly && isOpenSecretRequest(item)) return null;
    if (item.status === "pending") return "Not answered";
    if (item.status === "cancelled") return "Closed";
    const answer = ANSWERS[item.status];
    if (item.delivery === "queued") return `${answer}, not sent to the agent yet`;
    // In a chat that isn't running, an answer still on its way got lost with the agent.
    if (readOnly && (item.delivery === "unconfirmed" || item.delivery === "sending")) {
        return `${answer}, may not have reached the agent`;
    }
    return answer;
}

/** The row for the message that carries a late answer. It doesn't say that it arrived. */
export function secretAnswerRow(item: SdkSecretAnswerItem): { label: string; outcome: string } {
    return { label: `Your answer: ${item.label}`, outcome: ANSWERS[item.answer] };
}
