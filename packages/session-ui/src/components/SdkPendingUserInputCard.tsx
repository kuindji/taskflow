// Adapted from t3code (MIT, https://github.com/pingdotgg/t3code, 33ee8713): apps/web/src/components/chat/ComposerPendingUserInputPanel.tsx
import { memo, useState } from "react";
import type { SdkPendingUserInputRequest, SdkUserInputQuestion } from "@taskflow/shared";
import { EASE_OUT } from "../utils/AnimatedHeight";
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
    const [collapsed, setCollapsed] = useState(false);
    if (prevRequestId !== request.requestId) {
        setPrevRequestId(request.requestId);
        setDrafts({});
        setCollapsed(false);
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

    const questionCount = request.questions.length;

    return (
        <form
            onSubmit={handleSubmit}
            aria-label="Agent input request"
            className={cn(
                // Too long for its place, it gives up height and its questions scroll.
                collapsed ? "shrink-0" : "min-h-32",
                "flex flex-col rounded-xl border border-[color-mix(in_srgb,var(--ansi-cyan,var(--accent))_34%,var(--border))] bg-[color-mix(in_srgb,var(--ansi-cyan,var(--accent))_6%,var(--card))]",
                className,
            )}>
            <button
                type="button"
                aria-expanded={!collapsed}
                title={collapsed ? "Show the questions" : "Collapse to see the chat"}
                onClick={() => setCollapsed((prev) => !prev)}
                className="group focus-visible:ring-ring flex w-full shrink-0 items-center gap-2 rounded-xl px-4 py-3 text-left text-xs focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset">
                <svg
                    aria-hidden="true"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="size-3.5 shrink-0 text-[var(--ansi-cyan,var(--accent))]">
                    <circle cx="8" cy="8" r="6.3" />
                    <path d="M6.2 6.2a1.9 1.9 0 1 1 2.7 1.7c-.6.3-.9.7-.9 1.3M8 11.4v.1" />
                </svg>
                <span className="shrink-0 font-semibold text-[var(--ansi-cyan,var(--accent))]">
                    {questionCount > 1 ? `Has ${questionCount} questions` : "Has a question"}
                </span>
                <span className="text-muted-foreground min-w-0 flex-1 truncate">
                    {collapsed ? request.questions[0]?.question : null}
                </span>
                <svg
                    aria-hidden="true"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className={cn(
                        "text-muted-foreground group-hover:text-foreground size-3.5 shrink-0 transition-transform duration-200",
                        EASE_OUT,
                        collapsed && "rotate-180",
                    )}>
                    <path d="m4 6 4 4 4-4" />
                </svg>
            </button>

            {collapsed ? null : (
                <>
                    <div className="flex min-h-0 flex-col gap-5 overflow-y-auto overscroll-contain px-4">
                        {request.questions.map((question) => {
                            const draft = drafts[question.id] ?? { selected: [], freeText: "" };
                            const options = question.options ?? [];
                            const showFreeText = showsFreeText(question);

                            return (
                                <fieldset
                                    key={question.id}
                                    className="m-0 min-w-0 shrink-0 space-y-1.5 border-0 p-0">
                                    <legend className="text-foreground mb-2.5 block p-0 text-sm leading-5 font-medium">
                                        {question.header ? (
                                            <span className="text-muted-foreground mb-1 block text-[11px] leading-4 font-semibold tracking-wide uppercase">
                                                {question.header}
                                            </span>
                                        ) : null}
                                        {question.question}
                                        {question.required === false ? (
                                            <span className="text-muted-foreground ml-1.5 text-xs font-normal">
                                                (optional)
                                            </span>
                                        ) : null}
                                    </legend>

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
                                                    "flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left transition-colors duration-100 focus-visible:ring-1 focus-visible:ring-[var(--ansi-cyan,var(--accent))] focus-visible:outline-none focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-50",
                                                    isSelected
                                                        ? "bg-[color-mix(in_srgb,var(--ansi-cyan,var(--accent))_16%,transparent)]"
                                                        : "bg-foreground/4 hover:bg-foreground/8",
                                                )}>
                                                <span
                                                    aria-hidden="true"
                                                    className={cn(
                                                        "text-background mt-px inline-flex size-4 shrink-0 items-center justify-center",
                                                        question.multiSelect
                                                            ? "rounded-[5px]"
                                                            : "rounded-full",
                                                        isSelected
                                                            ? "bg-[var(--ansi-cyan,var(--accent))]"
                                                            : "bg-foreground/15",
                                                    )}>
                                                    {!isSelected ? null : question.multiSelect ? (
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
                                                    ) : (
                                                        <span className="size-1.5 rounded-full bg-current" />
                                                    )}
                                                </span>
                                                <span className="min-w-0 flex-1">
                                                    <span className="text-foreground block text-[13px] leading-[18px] font-medium">
                                                        {option.label}
                                                    </span>
                                                    {option.description &&
                                                    option.description !== option.label ? (
                                                        <span className="text-muted-foreground mt-0.5 block text-xs leading-[17px]">
                                                            {option.description}
                                                        </span>
                                                    ) : null}
                                                </span>
                                            </button>
                                        );
                                    })}

                                    {showFreeText ? (
                                        <input
                                            type={question.isSecret ? "password" : "text"}
                                            value={draft.freeText}
                                            onChange={(event) =>
                                                setFreeText(question, event.target.value)
                                            }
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
                                            className="bg-background/60 text-foreground placeholder:text-muted-foreground h-9 w-full rounded-lg border-0 px-3 text-[13px] focus-visible:ring-1 focus-visible:ring-[var(--ansi-cyan,var(--accent))] focus-visible:outline-none focus-visible:ring-inset disabled:opacity-50"
                                        />
                                    ) : null}
                                </fieldset>
                            );
                        })}
                    </div>

                    <div className="flex shrink-0 justify-end px-4 py-3">
                        <button
                            type="submit"
                            disabled={isDisabled || !allRequiredAnswered}
                            className="bg-accent text-accent-button-foreground focus-visible:ring-ring/50 inline-flex h-7 items-center justify-center rounded-md px-3 text-xs font-medium transition-colors duration-100 hover:bg-[color-mix(in_srgb,var(--foreground)_10%,var(--accent))] focus-visible:ring-[3px] focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-35">
                            {isResponding ? "Submitting…" : "Submit"}
                        </button>
                    </div>
                </>
            )}
        </form>
    );
});
