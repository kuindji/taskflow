import {
    resolveUserInputAnswers,
    showsFreeText,
    type QuestionDraft,
} from "@taskflow/session-ui/core";
import type { SdkPendingUserInputRequest, SdkUserInputQuestion } from "@taskflow/shared";
import { memo, useRef, useState, type ReactElement } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import { isActionable } from "../lib/request-submit";
import { useTheme } from "../theme/useTheme";
import { Button } from "../ui/Button";
import { TYPE } from "../ui/type";
import { useRequestSubmit, useSessionActions } from "./SessionContexts";
import { sessionUi, useSessionUi } from "./session-ui-store";

const EMPTY_DRAFT: QuestionDraft = { selected: [], freeText: "" };
const NO_DRAFTS: Record<string, QuestionDraft> = {};

/** A question from the agent: option rows (check marks for multi-select) and a free-text field. */
export const QuestionCard = memo(function QuestionCard(props: {
    request: SdkPendingUserInputRequest;
}): ReactElement {
    const theme = useTheme();
    const actions = useSessionActions();
    const { submit, pending } = useRequestSubmit();
    const { request } = props;
    // Answers live in the session's UI state: a recycled row must not lose them.
    const drafts = useSessionUi(
        actions.sessionKey,
        (ui) => ui.drafts[request.requestId] ?? NO_DRAFTS,
    );
    const setDrafts = (
        change: (prev: Record<string, QuestionDraft>) => Record<string, QuestionDraft>,
    ) => sessionUi.updateDrafts(actions.sessionKey, request.requestId, change);
    const [missingId, setMissingId] = useState<string | null>(null);
    const questionY = useRef<Record<string, number>>({});
    const actionable = !actions.readOnly && isActionable(submit, request.requestId, pending);
    const submitting = submit.submitting.includes(request.requestId);
    const error = submit.errors[request.requestId];

    const toggle = (question: SdkUserInputQuestion, value: string) => {
        setMissingId(null);
        setDrafts((prev) => {
            const existing = prev[question.id] ?? EMPTY_DRAFT;
            if (question.multiSelect) {
                return {
                    ...prev,
                    [question.id]: {
                        ...existing,
                        selected: existing.selected.includes(value)
                            ? existing.selected.filter((v) => v !== value)
                            : [...existing.selected, value],
                    },
                };
            }
            return { ...prev, [question.id]: { selected: [value], freeText: "" } };
        });
    };

    const setFreeText = (question: SdkUserInputQuestion, value: string) => {
        setMissingId(null);
        setDrafts((prev) => {
            const existing = prev[question.id] ?? EMPTY_DRAFT;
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

    const submitAnswers = () => {
        const { answers, missingQuestionId } = resolveUserInputAnswers(request, drafts);
        if (missingQuestionId !== null) {
            setMissingId(missingQuestionId);
            actions.scrollToRequest(request.requestId, questionY.current[missingQuestionId] ?? 0);
            return;
        }
        void actions.respondInput(request.requestId, answers);
    };

    return (
        <View
            accessibilityLabel="Agent input request"
            style={[
                styles.card,
                {
                    backgroundColor: theme.questionTint,
                    borderColor: theme.questionBorder,
                    borderLeftColor: theme.questionAccent,
                },
            ]}>
            <Text style={[styles.kicker, { color: theme.questionAccent }]}>
                {request.questions.length > 1
                    ? `has ${request.questions.length} questions`
                    : "has a question"}
            </Text>
            {request.questions.map((question) => {
                const draft = drafts[question.id] ?? EMPTY_DRAFT;
                const options = question.options ?? [];
                const missing = missingId === question.id;
                return (
                    <View
                        key={question.id}
                        onLayout={(event) => {
                            questionY.current[question.id] = event.nativeEvent.layout.y;
                        }}
                        style={styles.question}>
                        {question.header ? (
                            <Text style={[styles.header, { color: theme.mutedForeground }]}>
                                {question.header}
                            </Text>
                        ) : null}
                        <Text style={[styles.text, { color: theme.foreground }]}>
                            {question.question}
                            {question.required === false ? " (optional)" : ""}
                        </Text>
                        {options.map((option) => {
                            const value = option.value ?? option.label;
                            const selected = draft.selected.includes(value);
                            return (
                                <Pressable
                                    key={value}
                                    accessibilityRole={question.multiSelect ? "checkbox" : "radio"}
                                    accessibilityState={{
                                        checked: selected,
                                        disabled: !actionable,
                                    }}
                                    disabled={!actionable}
                                    onPress={() => toggle(question, value)}
                                    style={[
                                        styles.option,
                                        {
                                            borderColor: selected
                                                ? theme.questionAccent
                                                : theme.hairline,
                                            backgroundColor: selected
                                                ? theme.questionTint
                                                : theme.background,
                                        },
                                    ]}>
                                    <Text style={[styles.mark, { color: theme.questionAccent }]}>
                                        {selected ? (question.multiSelect ? "✓" : "●") : "○"}
                                    </Text>
                                    <View style={styles.optionText}>
                                        <Text
                                            style={[
                                                styles.optionLabel,
                                                { color: theme.foreground },
                                            ]}>
                                            {option.label}
                                        </Text>
                                        {option.description &&
                                        option.description !== option.label ? (
                                            <Text
                                                style={[
                                                    styles.optionDescription,
                                                    { color: theme.mutedForeground },
                                                ]}>
                                                {option.description}
                                            </Text>
                                        ) : null}
                                    </View>
                                </Pressable>
                            );
                        })}
                        {showsFreeText(question) ? (
                            <TextInput
                                accessibilityLabel={
                                    options.length > 0
                                        ? `Custom answer for ${question.question}`
                                        : question.question
                                }
                                placeholder={
                                    options.length > 0
                                        ? "Or type a custom answer…"
                                        : "Type your answer…"
                                }
                                placeholderTextColor={theme.mutedForeground}
                                secureTextEntry={question.isSecret === true}
                                autoCorrect={false}
                                value={draft.freeText}
                                onChangeText={(value) => setFreeText(question, value)}
                                editable={actionable}
                                style={[
                                    styles.input,
                                    {
                                        color: theme.foreground,
                                        backgroundColor: theme.background,
                                        borderColor: missing ? theme.destructive : theme.hairline,
                                    },
                                ]}
                            />
                        ) : null}
                        {missing ? (
                            <Text style={[styles.error, { color: theme.destructive }]}>
                                Answer this question to continue.
                            </Text>
                        ) : null}
                    </View>
                );
            })}
            <Button
                label={submitting ? "Submitting…" : "Submit"}
                variant="primary"
                disabled={!actionable}
                onPress={submitAnswers}
            />
            {error ? (
                <Text
                    accessibilityRole="alert"
                    style={[styles.error, { color: theme.destructive }]}>
                    {error}
                </Text>
            ) : null}
        </View>
    );
});

const styles = StyleSheet.create({
    card: {
        marginHorizontal: 16,
        marginVertical: 6,
        padding: 14,
        borderRadius: 16,
        borderWidth: 1,
        borderLeftWidth: 3,
        gap: 10,
    },
    kicker: { fontSize: TYPE.caption, fontWeight: "700" },
    question: { gap: 8 },
    header: { fontSize: TYPE.caption, fontWeight: "600", textTransform: "uppercase" },
    text: { fontSize: TYPE.body, fontWeight: "500" },
    option: {
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 12,
        minHeight: 44,
        padding: 10,
        borderRadius: 12,
        borderWidth: 1,
    },
    mark: { fontSize: TYPE.body, width: 20, textAlign: "center" },
    optionText: { flex: 1, minWidth: 0 },
    optionLabel: { fontSize: TYPE.second },
    optionDescription: { fontSize: TYPE.caption, marginTop: 2 },
    input: {
        minHeight: 44,
        paddingHorizontal: 12,
        borderRadius: 12,
        borderWidth: 1,
        fontSize: 16,
    },
    error: { fontSize: TYPE.caption },
});
