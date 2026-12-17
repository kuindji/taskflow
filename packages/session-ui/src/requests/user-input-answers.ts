import type { SdkPendingUserInputRequest, SdkUserInputQuestion } from "@taskflow/shared";

export interface QuestionDraft {
    selected: string[];
    freeText: string;
}

/** True when the question takes typed text: free text is allowed, or there are no options to pick. */
export function showsFreeText(question: SdkUserInputQuestion): boolean {
    return question.allowFreeText !== false || (question.options ?? []).length === 0;
}

export function buildSubmittedAnswer(
    question: SdkUserInputQuestion,
    draft: QuestionDraft | undefined,
): string | string[] | null {
    const selected = draft?.selected ?? [];
    const trimmedFree = draft?.freeText.trim() ?? "";

    if (question.multiSelect) {
        const combined = [...selected];
        if (trimmedFree.length > 0 && !combined.includes(trimmedFree)) {
            combined.push(trimmedFree);
        }
        return combined.length > 0 ? combined : null;
    }

    if (trimmedFree.length > 0) {
        return trimmedFree;
    }
    if (selected.length > 0) {
        return selected[0] ?? null;
    }
    return null;
}

/**
 * Collects the answers for a request. `missingQuestionId` is the first required question that
 * has no answer (and does not allow an empty one); the request can't be submitted until it is null.
 */
export function resolveUserInputAnswers(
    request: SdkPendingUserInputRequest,
    drafts: Record<string, QuestionDraft>,
): { answers: Record<string, string | string[]>; missingQuestionId: string | null } {
    const answers: Record<string, string | string[]> = {};
    let missingQuestionId: string | null = null;
    for (const question of request.questions) {
        const answer = buildSubmittedAnswer(question, drafts[question.id]);
        if (answer === null) {
            if (question.required !== false) {
                if (question.allowEmpty === true) {
                    answers[question.id] = question.multiSelect ? [] : "";
                } else {
                    missingQuestionId ??= question.id;
                }
            }
        } else {
            answers[question.id] = answer;
        }
    }
    return { answers, missingQuestionId };
}
