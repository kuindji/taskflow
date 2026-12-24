import {
    resolveUserInputAnswers,
    showsFreeText,
    type QuestionDraft,
} from "@taskflow/session-ui/core";
import type { SdkPendingUserInputRequest, SdkUserInputQuestion } from "@taskflow/shared";
import { memo, type ReactElement } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { isActionable } from "../lib/request-submit";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { PenIcon } from "../ui/PenIcon";
import { CONTROL_HEIGHT } from "../ui/tokens";
import { TYPE } from "../ui/type";
import {
    REQUEST_FIELD_PADDING,
    RequestActions,
    RequestButton,
    RequestField,
    RequestForm,
    useRequestColors,
} from "./RequestForm";
import { useRequestSubmit, useSessionActions } from "./SessionContexts";
import { sessionUi, useSessionUi } from "./session-ui-store";

const EMPTY_DRAFT: QuestionDraft = { selected: [], freeText: "" };
const NO_DRAFTS: Record<string, QuestionDraft> = {};
const MARK_SIZE = 22;
const MARK_GAP = 12;
/** How far a row of an option reaches past the text on both sides. */
const OPTION_BLEED = 8;

/** The agent's questions: options as rows, and an own answer in one row with the button. */
export const QuestionForm = memo(function QuestionForm(props: {
    request: SdkPendingUserInputRequest;
}): ReactElement {
    const colors = useRequestColors();
    const actions = useSessionActions();
    const { submit, pending } = useRequestSubmit();
    const { request } = props;
    // Answers live in the session's UI state: they outlive a tab switch.
    const drafts = useSessionUi(
        actions.sessionKey,
        (ui) => ui.drafts[request.requestId] ?? NO_DRAFTS,
    );
    const setDraft = (
        question: SdkUserInputQuestion,
        change: (draft: QuestionDraft) => QuestionDraft,
    ) =>
        sessionUi.updateDrafts(actions.sessionKey, request.requestId, (prev) => ({
            ...prev,
            [question.id]: change(prev[question.id] ?? EMPTY_DRAFT),
        }));
    const actionable = !actions.readOnly && isActionable(submit, request.requestId, pending);
    const submitting = submit.submitting.includes(request.requestId);
    const { answers, missingQuestionId } = resolveUserInputAnswers(request, drafts);
    const canSubmit = actionable && missingQuestionId === null;

    const toggle = (question: SdkUserInputQuestion, value: string) =>
        setDraft(question, (draft) => {
            if (!question.multiSelect) return { selected: [value], freeText: "" };
            const selected = draft.selected.includes(value)
                ? draft.selected.filter((other) => other !== value)
                : [...draft.selected, value];
            return { ...draft, selected };
        });

    const submitAnswers = () => {
        if (canSubmit) void actions.respondInput(request.requestId, answers);
    };

    const freeTextField = (question: SdkUserInputQuestion, isLast: boolean) => {
        const hasOptions = (question.options ?? []).length > 0;
        return (
            <RequestField
                label={hasOptions ? `Custom answer for ${question.question}` : question.question}
                hideLabel
                placeholder={hasOptions ? "Or type an answer…" : "Type your answer…"}
                secureTextEntry={question.isSecret === true}
                value={drafts[question.id]?.freeText ?? ""}
                onChangeText={(freeText) =>
                    setDraft(question, (draft) => ({
                        selected:
                            !question.multiSelect && freeText.trim().length > 0
                                ? []
                                : draft.selected,
                        freeText,
                    }))
                }
                editable={actionable}
                returnKeyType={isLast ? "send" : "done"}
                onSubmitEditing={isLast ? submitAnswers : undefined}
            />
        );
    };

    const lastQuestion = request.questions.at(-1);
    // One question's field stays in view with the button. With more, each stays with its question.
    const footerQuestion = request.questions.length === 1 ? lastQuestion : undefined;
    return (
        <RequestForm
            label="Agent input request"
            error={submit.errors[request.requestId]}
            footer={
                <View style={(footerQuestion?.options ?? []).length > 0 && styles.underOptions}>
                    <RequestActions>
                        {footerQuestion && showsFreeText(footerQuestion)
                            ? freeTextField(footerQuestion, true)
                            : null}
                        <RequestButton
                            main
                            label={submitting ? "Submitting…" : "Submit"}
                            disabled={!canSubmit}
                            onPress={submitAnswers}
                        />
                    </RequestActions>
                </View>
            }>
            <View style={styles.questions}>
                {request.questions.map((question) => {
                    const selected = drafts[question.id]?.selected ?? [];
                    const options = question.options ?? [];
                    return (
                        <View key={question.id}>
                            {question.header ? (
                                <AppText
                                    weight="medium"
                                    style={[styles.header, { color: colors.muted }]}>
                                    {question.header}
                                </AppText>
                            ) : null}
                            <AppText weight="medium" style={[styles.text, { color: colors.text }]}>
                                {question.question}
                                {question.required === false ? (
                                    <AppText style={[styles.header, { color: colors.muted }]}>
                                        {" (optional)"}
                                    </AppText>
                                ) : null}
                            </AppText>
                            {options.length > 0 ? (
                                <View style={styles.options}>
                                    {options.map((option) => {
                                        const value = option.value ?? option.label;
                                        return (
                                            <OptionRow
                                                key={value}
                                                label={option.label}
                                                description={option.description}
                                                checked={selected.includes(value)}
                                                multiple={question.multiSelect === true}
                                                disabled={!actionable}
                                                onPress={() => toggle(question, value)}
                                            />
                                        );
                                    })}
                                </View>
                            ) : null}
                            {question !== footerQuestion && showsFreeText(question) ? (
                                <View
                                    style={[
                                        styles.ownAnswer,
                                        options.length > 0 && styles.underOptions,
                                    ]}>
                                    {freeTextField(question, question === lastQuestion)}
                                </View>
                            ) : null}
                        </View>
                    );
                })}
            </View>
        </RequestForm>
    );
});

function OptionRow({
    label,
    description,
    checked,
    multiple,
    disabled,
    onPress,
}: {
    label: string;
    description?: string;
    checked: boolean;
    multiple: boolean;
    disabled: boolean;
    onPress: () => void;
}): ReactElement {
    const theme = useTheme();
    const colors = useRequestColors();
    return (
        <Pressable
            accessibilityRole={multiple ? "checkbox" : "radio"}
            accessibilityState={{ checked, disabled }}
            disabled={disabled}
            onPress={onPress}
            style={({ pressed }) => [
                styles.option,
                (checked || pressed) && {
                    backgroundColor: checked ? colors.chosen : colors.pressed,
                },
            ]}>
            <View
                style={[
                    styles.mark,
                    multiple ? styles.box : styles.radio,
                    { borderColor: checked ? theme.accent : colors.mark },
                    checked && (multiple ? { backgroundColor: theme.accent } : styles.radioChecked),
                ]}>
                {checked && multiple ? (
                    <PenIcon name="check" color={theme.accentForeground} size={13} />
                ) : null}
            </View>
            <View style={styles.optionText}>
                <AppText style={[styles.optionLabel, { color: colors.text }]}>{label}</AppText>
                {description && description !== label ? (
                    <AppText style={[styles.optionDescription, { color: colors.muted }]}>
                        {description}
                    </AppText>
                ) : null}
            </View>
        </Pressable>
    );
}

const styles = StyleSheet.create({
    questions: { gap: 22 },
    header: { fontSize: TYPE.caption, lineHeight: 18 },
    text: { fontSize: TYPE.md, lineHeight: 22 },
    options: { marginTop: 6, marginHorizontal: -OPTION_BLEED },
    option: {
        flexDirection: "row",
        alignItems: "flex-start",
        gap: MARK_GAP,
        minHeight: CONTROL_HEIGHT.md,
        paddingHorizontal: OPTION_BLEED,
        paddingVertical: 11,
        borderRadius: 12,
    },
    mark: {
        width: MARK_SIZE,
        height: MARK_SIZE,
        borderWidth: 1.5,
        alignItems: "center",
        justifyContent: "center",
    },
    radio: { borderRadius: MARK_SIZE / 2 },
    radioChecked: { borderWidth: 7 },
    box: { borderRadius: 6 },
    optionText: { flex: 1, minWidth: 0 },
    optionLabel: { fontSize: TYPE.second, lineHeight: 22 },
    optionDescription: { fontSize: TYPE.caption, lineHeight: 18, marginTop: 1 },
    ownAnswer: { marginTop: 14 },
    // The text in the field lines up with the option names.
    underOptions: { paddingLeft: MARK_SIZE + MARK_GAP - REQUEST_FIELD_PADDING },
});
