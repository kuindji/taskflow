import {
    resolveUserInputAnswers,
    showsFreeText,
    type QuestionDraft,
} from "@taskflow/session-ui/core";
import {
    mixColors,
    type SdkPendingUserInputRequest,
    type SdkUserInputQuestion,
} from "@taskflow/shared";
import { memo, useRef, useState, type ReactElement } from "react";
import { Pressable, StyleSheet, TextInput, View } from "react-native";

import { isActionable } from "../lib/request-submit";
import { FONT_SANS } from "../theme/ThemeProvider";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { Button } from "../ui/Button";
import { PenIcon } from "../ui/PenIcon";
import { RADIUS } from "../ui/tokens";
import { TYPE } from "../ui/type";
import { useRequestSubmit, useSessionActions } from "./SessionContexts";
import { sessionUi, useSessionUi } from "./session-ui-store";

const EMPTY_DRAFT: QuestionDraft = { selected: [], freeText: "" };
const NO_DRAFTS: Record<string, QuestionDraft> = {};

/** A question from the agent: borderless option rows (Pen check for multi-select) and free-text field. */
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

    const unselectedFill = mixColors(theme.background, theme.questionTint, 0.55);
    const selectedFill = mixColors(theme.questionAccent, theme.background, 0.18);
    const inputFill = mixColors(theme.background, theme.questionTint, 0.68);
    const indicatorUnselected = mixColors(theme.mutedForeground, theme.questionTint, 0.22);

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
            style={[styles.card, { backgroundColor: theme.questionTint }]}>
            <View style={styles.kickerRow}>
                <PenIcon name="help" color={theme.questionAccent} size={14} />
                <AppText
                    weight="semibold"
                    style={[styles.kicker, { color: theme.questionAccent }]}>
                    {request.questions.length > 1
                        ? `Has ${request.questions.length} questions`
                        : "Has a question"}
                </AppText>
            </View>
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
                            <AppText
                                weight="semibold"
                                style={[styles.header, { color: theme.mutedForeground }]}>
                                {question.header}
                            </AppText>
                        ) : null}
                        <AppText
                            weight="medium"
                            style={[styles.text, { color: theme.foreground }]}>
                            {question.question}
                            {question.required === false ? " (optional)" : ""}
                        </AppText>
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
                                            backgroundColor: selected
                                                ? selectedFill
                                                : unselectedFill,
                                        },
                                    ]}>
                                    {question.multiSelect ? (
                                        <View
                                            style={[
                                                styles.checkbox,
                                                {
                                                    backgroundColor: selected
                                                        ? theme.questionAccent
                                                        : indicatorUnselected,
                                                },
                                            ]}>
                                            {selected ? (
                                                <PenIcon
                                                    name="check"
                                                    color={theme.background}
                                                    size={12}
                                                />
                                            ) : null}
                                        </View>
                                    ) : (
                                        <View
                                            style={[
                                                styles.radio,
                                                {
                                                    backgroundColor: selected
                                                        ? theme.questionAccent
                                                        : indicatorUnselected,
                                                },
                                            ]}>
                                            {selected ? (
                                                <View
                                                    style={[
                                                        styles.radioInner,
                                                        { backgroundColor: theme.background },
                                                    ]}
                                                />
                                            ) : null}
                                        </View>
                                    )}
                                    <View style={styles.optionText}>
                                        <AppText
                                            weight={selected ? "semibold" : "regular"}
                                            style={[
                                                styles.optionLabel,
                                                { color: theme.foreground },
                                            ]}>
                                            {option.label}
                                        </AppText>
                                        {option.description &&
                                        option.description !== option.label ? (
                                            <AppText
                                                style={[
                                                    styles.optionDescription,
                                                    { color: theme.mutedForeground },
                                                ]}>
                                                {option.description}
                                            </AppText>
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
                                        backgroundColor: missing
                                            ? theme.destructiveTint
                                            : inputFill,
                                        fontFamily: FONT_SANS.regular,
                                    },
                                ]}
                            />
                        ) : null}
                        {missing ? (
                            <AppText style={[styles.error, { color: theme.destructive }]}>
                                Answer this question to continue.
                            </AppText>
                        ) : null}
                    </View>
                );
            })}
            <Button
                size="sm"
                label={submitting ? "Submitting…" : "Submit"}
                variant="primary"
                disabled={!actionable}
                onPress={submitAnswers}
                style={styles.submitButton}
            />
            {error ? (
                <AppText
                    accessibilityRole="alert"
                    style={[styles.error, { color: theme.destructive }]}>
                    {error}
                </AppText>
            ) : null}
        </View>
    );
});

const styles = StyleSheet.create({
    card: {
        marginHorizontal: 16,
        marginVertical: 6,
        padding: 16,
        borderRadius: RADIUS.md,
        gap: 12,
    },
    kickerRow: { flexDirection: "row", alignItems: "center", gap: 6 },
    kicker: { fontSize: 12.5, lineHeight: 16 },
    question: { gap: 8 },
    header: { fontSize: TYPE.xs, textTransform: "uppercase", letterSpacing: 0.4 },
    text: { fontSize: TYPE.md, lineHeight: 22 },
    option: {
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 12,
        minHeight: 44,
        paddingHorizontal: 12,
        paddingVertical: 11,
        borderRadius: 13,
    },
    checkbox: {
        width: 20,
        height: 20,
        borderRadius: 6,
        marginTop: 1,
        alignItems: "center",
        justifyContent: "center",
    },
    radio: {
        width: 20,
        height: 20,
        borderRadius: 10,
        marginTop: 1,
        alignItems: "center",
        justifyContent: "center",
    },
    radioInner: {
        width: 8,
        height: 8,
        borderRadius: 4,
    },
    optionText: { flex: 1, minWidth: 0 },
    optionLabel: { fontSize: TYPE.second, lineHeight: 21 },
    optionDescription: { fontSize: TYPE.caption, lineHeight: 18, marginTop: 2 },
    input: {
        minHeight: 44,
        paddingHorizontal: 14,
        borderRadius: 13,
        fontSize: TYPE.second,
    },
    submitButton: { alignSelf: "flex-start", marginTop: 2 },
    error: { fontSize: TYPE.caption },
});
