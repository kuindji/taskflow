// Adapted from t3code (MIT, https://github.com/pingdotgg/t3code, 33ee8713): apps/web/src/components/chat/ComposerPendingUserInputPanel.tsx
import { memo, useState } from "react";
import type { SdkPendingUserInputRequest, SdkUserInputQuestion } from "@taskflow/shared";
import { cn } from "../utils/cn";
import {
    resolveUserInputAnswers,
    showsFreeText,
    type QuestionDraft,
} from "../requests/user-input-answers";

export interface SdkPendingUserInputCardProps {
    request: SdkPendingUserInputRequest;
    isResponding?: boolean;
    disabled?: boolean;
    onSubmit: (
        requestId: string,
        answers: Record<string, string | string[]>,
    ) => Promise<void> | void;
    className?: string;
}

export const SdkPendingUserInputCard = memo(function SdkPendingUserInputCard({
    request,
    isResponding = false,
    disabled = false,
    onSubmit,
    className,
}: SdkPendingUserInputCardProps) {
    const [prevRequestId, setPrevRequestId] = useState(request.requestId);
    const [drafts, setDrafts] = useState<Record<string, QuestionDraft>>({});
    if (prevRequestId !== request.requestId) {
        setPrevRequestId(request.requestId);
        setDrafts({});
    }
    const isDisabled = disabled || isResponding;

    const toggleOption = (question: SdkUserInputQuestion, optionValue: string) => {
        if (isDisabled) return;
        setDrafts((prev) => {
            const existing = prev[question.id] ?? { selected: [], freeText: "" };
            if (question.multiSelect) {
                const exists = existing.selected.includes(optionValue);
                return {
                    ...prev,
                    [question.id]: {
                        ...existing,
                        selected: exists
                            ? existing.selected.filter((v) => v !== optionValue)
                            : [...existing.selected, optionValue],
                    },
                };
            }
            return {
                ...prev,
                [question.id]: {
                    selected: [optionValue],
                    freeText: "",
                },
            };
        });
    };

    const setFreeText = (question: SdkUserInputQuestion, value: string) => {
        if (isDisabled) return;
        setDrafts((prev) => {
            const existing = prev[question.id] ?? { selected: [], freeText: "" };
            return {
                ...prev,
                [question.id]: {
                    selected:
                        !question.multiSelect && value.trim().length > 0 ? [] : existing.selected,
                    freeText: value,
                },
            };
        });
    };

    const { answers: resolvedAnswers, missingQuestionId } = resolveUserInputAnswers(
        request,
        drafts,
    );
    const allRequiredAnswered = missingQuestionId === null;

    const handleSubmit = (event: React.SyntheticEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (isDisabled || !allRequiredAnswered) return;
        void onSubmit(request.requestId, resolvedAnswers);
    };

    return (
        <form
            onSubmit={handleSubmit}
            aria-label="Agent input request"
            className={cn(
                "rounded-xl border border-[color-mix(in_srgb,var(--ansi-cyan,var(--accent))_34%,var(--border))] border-l-[3px] border-l-[var(--ansi-cyan,var(--accent))] bg-[color-mix(in_srgb,var(--ansi-cyan,var(--accent))_6%,var(--card))] p-3.5 shadow-sm",
                className,
            )}>
            <div className="mb-3 flex items-center justify-between gap-2">
                <span className="rounded-md bg-[color-mix(in_srgb,var(--ansi-cyan,var(--accent))_14%,var(--card))] px-2 py-0.5 text-xs font-semibold text-[var(--ansi-cyan,var(--accent))]">
                    Input requested
                </span>
                {request.questions.length > 1 ? (
                    <span className="text-muted-foreground text-xs tabular-nums">
                        {request.questions.length} questions
                    </span>
                ) : null}
            </div>

            <div className="space-y-4">
                {request.questions.map((question, qIndex) => {
                    const draft = drafts[question.id] ?? { selected: [], freeText: "" };
                    const options = question.options ?? [];
                    const showFreeText = showsFreeText(question);

                    return (
                        <fieldset
                            key={question.id}
                            className="border-border/60 m-0 space-y-2 border-0 p-0">
                            <legend className="text-foreground mb-1 block text-sm font-medium">
                                {question.header ? (
                                    <span className="text-muted-foreground mr-1.5 text-xs font-semibold uppercase">
                                        {question.header}
                                    </span>
                                ) : request.questions.length > 1 ? (
                                    <span className="text-muted-foreground mr-1.5 text-xs tabular-nums">
                                        {qIndex + 1}.
                                    </span>
                                ) : null}
                                {question.question}
                                {question.required === false ? (
                                    <span className="text-muted-foreground ml-1.5 text-xs font-normal">
                                        (optional)
                                    </span>
                                ) : null}
                            </legend>

                            {options.length > 0 ? (
                                <div className="space-y-1.5">
                                    {options.map((option) => {
                                        const optionValue = option.value ?? option.label;
                                        const isSelected = draft.selected.includes(optionValue);
                                        return (
                                            <button
                                                key={optionValue}
                                                type="button"
                                                aria-pressed={isSelected}
                                                disabled={isDisabled}
                                                onClick={() => toggleOption(question, optionValue)}
                                                className={cn(
                                                    "focus-visible:ring-ring flex min-h-[44px] w-full items-start gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50",
                                                    isSelected
                                                        ? "border-[var(--ansi-cyan,var(--accent))] bg-[color-mix(in_srgb,var(--ansi-cyan,var(--accent))_12%,var(--card))] text-foreground"
                                                        : "border-border/70 bg-background/60 text-foreground/85 hover:bg-secondary/50",
                                                )}>
                                                <span
                                                    aria-hidden="true"
                                                    className={cn(
                                                        "mt-0.5 inline-flex size-4 shrink-0 items-center justify-center border text-[10px]",
                                                        question.multiSelect
                                                            ? "rounded"
                                                            : "rounded-full",
                                                        isSelected
                                                            ? "border-[var(--ansi-cyan,var(--accent))] bg-[var(--ansi-cyan,var(--accent))] text-background"
                                                            : "border-muted-foreground/60",
                                                    )}>
                                                    {isSelected
                                                        ? question.multiSelect
                                                            ? "✓"
                                                            : "●"
                                                        : null}
                                                </span>
                                                <span className="min-w-0 flex-1">
                                                    <span className="block text-sm font-medium">
                                                        {option.label}
                                                    </span>
                                                    {option.description &&
                                                    option.description !== option.label ? (
                                                        <span className="text-muted-foreground mt-0.5 block text-xs">
                                                            {option.description}
                                                        </span>
                                                    ) : null}
                                                </span>
                                            </button>
                                        );
                                    })}
                                </div>
                            ) : null}

                            {showFreeText ? (
                                <input
                                    type={question.isSecret ? "password" : "text"}
                                    value={draft.freeText}
                                    onChange={(event) => setFreeText(question, event.target.value)}
                                    placeholder={
                                        options.length > 0
                                            ? "Or type a custom answer…"
                                            : "Type your answer…"
                                    }
                                    aria-label={
                                        options.length > 0
                                            ? `Custom answer for ${question.question}`
                                            : question.question
                                    }
                                    disabled={isDisabled}
                                    className="border-border bg-background text-foreground placeholder:text-muted-foreground focus-visible:ring-ring min-h-[44px] w-full rounded-lg border px-3 py-2 text-base focus-visible:ring-2 focus-visible:outline-none sm:text-sm"
                                />
                            ) : null}
                        </fieldset>
                    );
                })}
            </div>

            <div className="mt-3.5 flex justify-end">
                <button
                    type="submit"
                    disabled={isDisabled || !allRequiredAnswered}
                    className="bg-accent text-accent-foreground hover:bg-accent/90 focus-visible:ring-ring inline-flex min-h-[44px] items-center justify-center rounded-lg px-4 py-2 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50">
                    {isResponding ? "Submitting…" : "Submit"}
                </button>
            </div>
        </form>
    );
});
