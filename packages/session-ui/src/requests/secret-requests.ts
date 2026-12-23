import type { SecretRequestInput, SecretRequestReply } from "@taskflow/shared";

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
