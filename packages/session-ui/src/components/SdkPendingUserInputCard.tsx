// Adapted from t3code (MIT, https://github.com/pingdotgg/t3code, 33ee8713): apps/web/src/components/chat/ComposerPendingUserInputPanel.tsx
import { memo, useState } from "react";
import type { SdkPendingUserInputRequest, SdkUserInputQuestion } from "@taskflow/shared";
import { cn } from "../utils/cn";
import {
    resolveUserInputAnswers,
    showsFreeText,
    type QuestionDraft,
} from "../requests/user-input-answers";
import {
    REQUEST_FIELD,
    REQUEST_MAIN_BUTTON,
    REQUEST_SIDES,
    RequestFormFooter,
} from "./request-form";

/** From the text's left edge to the option names': a mark and the gap after it. */
const OPTION_INDENT = "pl-[25px]";

export interface SdkPendingUserInputCardProps {
    request: SdkPendingUserInputRequest;
    isResponding?: boolean;
    disabled?: boolean;
    /** Why the last answer didn't go through. */
    error?: string | null;
    onSubmit: (
        requestId: string,
        answers: Record<string, string | string[]>,
    ) => Promise<void> | void;
}

export const SdkPendingUserInputCard = memo(function SdkPendingUserInputCard({
    request,
    isResponding = false,
    disabled = false,
    error,
    onSubmit,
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

    const lastQuestion = request.questions.at(-1);
    const freeTextField = (question: SdkUserInputQuestion) => {
        const hasOptions = (question.options ?? []).length > 0;
        return (
            <input
                type={question.isSecret ? "password" : "text"}
                value={drafts[question.id]?.freeText ?? ""}
                onChange={(event) => setFreeText(question, event.target.value)}
                placeholder={hasOptions ? "Or type a custom answer…" : "Type your answer…"}
                aria-label={
                    hasOptions ? `Custom answer for ${question.question}` : question.question
                }
                disabled={isDisabled}
                className={REQUEST_FIELD}
            />
        );
    };

    return (
        <form onSubmit={handleSubmit} aria-label="Agent input request">
            <div className={cn("flex flex-col gap-5 pt-px", REQUEST_SIDES)}>
                {request.questions.map((question) => {
                    const selected = drafts[question.id]?.selected ?? [];
                    const options = question.options ?? [];

                    return (
                        <fieldset key={question.id} className="m-0 min-w-0 border-0 p-0">
                            <legend className="text-foreground block p-0 text-[13px] leading-5">
                                {question.header ? (
                                    <span className="text-muted-foreground mb-0.5 block text-xs font-medium">
                                        {question.header}
                                    </span>
                                ) : null}
                                {question.question}
                                {question.required === false ? (
                                    <span className="text-muted-foreground ml-1.5 text-xs">
                                        (optional)
                                    </span>
                                ) : null}
                            </legend>

                            {options.length > 0 ? (
                                <div className="-mx-[9px] mt-[9px] flex flex-col gap-0.5">
                                    {options.map((option) => {
                                        const optionValue = option.value ?? option.label;
                                        const isSelected = selected.includes(optionValue);
                                        return (
                                            <button
                                                key={optionValue}
                                                type="button"
                                                aria-pressed={isSelected}
                                                disabled={isDisabled}
                                                onClick={() => toggleOption(question, optionValue)}
                                                className={cn(
                                                    "focus-visible:ring-foreground/28 flex w-full items-start gap-2.5 rounded-lg px-[9px] py-[7px] text-left transition-colors duration-150 focus-visible:ring-1 focus-visible:outline-none focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-50",
                                                    isSelected
                                                        ? "bg-foreground/8"
                                                        : "hover:bg-foreground/5",
                                                )}>
                                                <OptionMark
                                                    checked={isSelected}
                                                    multiple={question.multiSelect === true}
                                                />
                                                <span className="min-w-0 flex-1">
                                                    <span className="text-foreground block text-[13px] leading-5">
                                                        {option.label}
                                                    </span>
                                                    {option.description &&
                                                    option.description !== option.label ? (
                                                        <span className="text-muted-foreground block text-xs leading-[18px]">
                                                            {option.description}
                                                        </span>
                                                    ) : null}
                                                </span>
                                            </button>
                                        );
                                    })}
                                </div>
                            ) : null}

                            {question !== lastQuestion && showsFreeText(question) ? (
                                <div className={cn("mt-3.5", options.length > 0 && OPTION_INDENT)}>
                                    {freeTextField(question)}
                                </div>
                            ) : null}
                        </fieldset>
                    );
                })}
            </div>

            <RequestFormFooter
                error={error}
                className={cn((lastQuestion?.options ?? []).length > 0 && OPTION_INDENT)}>
                {lastQuestion && showsFreeText(lastQuestion) ? freeTextField(lastQuestion) : null}
                <button
                    type="submit"
                    disabled={isDisabled || !allRequiredAnswered}
                    className={REQUEST_MAIN_BUTTON}>
                    {isResponding ? "Submitting…" : "Submit"}
                </button>
            </RequestFormFooter>
        </form>
    );
});

function OptionMark({ checked, multiple }: { checked: boolean; multiple: boolean }) {
    if (!multiple) {
        return (
            <span
                aria-hidden="true"
                className={cn(
                    "mt-[2.5px] size-[15px] shrink-0 rounded-full transition-[border] duration-150",
                    checked ? "border-accent border-[5px]" : "border-foreground/38 border-[1.5px]",
                )}
            />
        );
    }
    return (
        <span
            aria-hidden="true"
            className={cn(
                "mt-[2.5px] inline-flex size-[15px] shrink-0 items-center justify-center rounded-[4px]",
                checked
                    ? "bg-accent text-accent-button-foreground"
                    : "border-foreground/38 border-[1.5px]",
            )}>
            {checked ? (
                <svg
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="size-3">
                    <path d="m3.5 8.5 3 3 6-7" />
                </svg>
            ) : null}
        </span>
    );
}
