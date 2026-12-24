// Ported from t3code (MIT): apps/mobile/src/features/threads/SecretRequestCard.tsx at 38ca159 (the emptied fields while an answer is sent and the way through the fields, without secret providers).
import {
    SECRET_ACCESS_LABEL,
    SECRET_ACCESS_NOTE,
    SECRET_UNCONFIRMED_TEXT,
    secretCardKey,
    secretSaveReply,
    typedSecret,
} from "@taskflow/session-ui/core";
import {
    secretRequestInputs,
    secretRequestReasonParts,
    type SdkSecretRequestItem,
    type SecretRequestInput,
    type SecretRequestReply,
} from "@taskflow/shared";
import { memo, useRef, useState, type ReactElement, type Ref } from "react";
import { Alert, Linking, Pressable, StyleSheet, View } from "react-native";

import { EMPTY_SECRET_CARD } from "../lib/session-ui-state";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { TYPE } from "../ui/type";
import {
    RequestActions,
    RequestButton,
    RequestField,
    RequestForm,
    useRequestColors,
    type RequestFieldHandle,
} from "./RequestForm";
import { useSessionActions } from "./SessionContexts";
import { sessionUi, useSessionUi } from "./session-ui-store";

/** An agent's request for a key, or an answer to one that may not have arrived. */
export const SecretRequestForm = memo(function SecretRequestForm(props: {
    request: SdkSecretRequestItem;
}): ReactElement {
    const colors = useRequestColors();
    const { sessionKey, answerSecret } = useSessionActions();
    const { request } = props;
    const cardKey = secretCardKey(request);
    // The typed text lives outside the form: a tab switch drops the form.
    const { draft, sending, error } = useSessionUi(
        sessionKey,
        (ui) => ui.secrets[cardKey] ?? EMPTY_SECRET_CARD,
    );
    const inputRefs = useRef<(RequestFieldHandle | null)[]>([]);

    const isUnconfirmed = request.status !== "pending";
    const inputs = secretRequestInputs(request);
    const canSave = secretSaveReply(inputs, draft) !== null;

    const send = async (reply: SecretRequestReply) => {
        // Return and a tap can both send before a render.
        if (sessionUi.getSecret(sessionKey, cardKey).sending) return;
        sessionUi.beginSecret(sessionKey, cardKey);
        let failure: string | null = null;
        try {
            await answerSecret(request.id, reply);
        } catch (err) {
            failure = err instanceof Error ? err.message : String(err);
        }
        sessionUi.endSecret(sessionKey, cardKey, failure);
    };

    const save = () => {
        const reply = secretSaveReply(inputs, sessionUi.getSecret(sessionKey, cardKey).draft);
        if (reply) void send(reply);
    };

    const secretField = (input: SecretRequestInput, index: number) => {
        const isLast = index === inputs.length - 1;
        return (
            <SecretField
                key={input.key}
                inputRef={(handle) => {
                    inputRefs.current[index] = handle;
                }}
                input={input}
                hideLabel={request.fields === undefined}
                value={sending ? "" : typedSecret(draft, input.key)}
                disabled={sending}
                isLast={isLast}
                onChange={(value) => sessionUi.typeSecret(sessionKey, cardKey, input.key, value)}
                onSubmit={isLast ? save : () => inputRefs.current[index + 1]?.focus()}
            />
        );
    };

    const text = [styles.text, { color: colors.text }];
    if (isUnconfirmed) {
        return (
            <RequestForm
                label={`Your answer: ${request.label}`}
                error={error}
                footer={
                    <RequestActions>
                        <RequestButton
                            label="Dismiss"
                            disabled={sending}
                            onPress={() => void send({ type: "dismiss" })}
                        />
                        <RequestButton
                            main
                            label="Send again"
                            disabled={sending}
                            onPress={() => void send({ type: "resend" })}
                        />
                    </RequestActions>
                }>
                <AppText style={text}>{SECRET_UNCONFIRMED_TEXT}</AppText>
            </RequestForm>
        );
    }
    return (
        <RequestForm
            label={`Key request: ${request.label}`}
            error={error}
            footer={
                <View style={styles.footer}>
                    {inputs.length === 1 ? inputs.map(secretField) : null}
                    <RequestActions>
                        <RequestButton
                            label="Decline"
                            disabled={sending}
                            onPress={() => void send({ type: "decline" })}
                        />
                        <RequestButton
                            main
                            label="Save"
                            disabled={sending || !canSave}
                            onPress={save}
                        />
                    </RequestActions>
                </View>
            }>
            <Reason request={request} />
            <Pressable
                accessibilityRole="button"
                accessibilityLabel={SECRET_ACCESS_LABEL}
                hitSlop={{ top: 6, bottom: 12, right: 24 }}
                onPress={() => Alert.alert(SECRET_ACCESS_LABEL, `${SECRET_ACCESS_NOTE}.`)}
                style={styles.access}>
                <AppText style={[styles.accessText, { color: colors.muted }]}>
                    {SECRET_ACCESS_LABEL}
                </AppText>
            </Pressable>
            {inputs.length > 1 ? (
                <View style={styles.fields}>{inputs.map(secretField)}</View>
            ) : null}
        </RequestForm>
    );
});

function Reason(props: { request: SdkSecretRequestItem }): ReactElement {
    const theme = useTheme();
    const colors = useRequestColors();
    const { before, link, after } = secretRequestReasonParts(props.request);
    return (
        <AppText selectable style={[styles.text, { color: colors.text }]}>
            {before}
            {link ? (
                <AppText
                    weight="medium"
                    accessibilityRole="link"
                    onPress={() => void Linking.openURL(link.href).catch(() => {})}
                    style={{ color: theme.accent }}>
                    {`${link.host}\u00a0↗\ufe0e`}
                </AppText>
            ) : null}
            {after}
        </AppText>
    );
}

function SecretField({
    inputRef,
    input,
    hideLabel,
    value,
    disabled,
    isLast,
    onChange,
    onSubmit,
}: {
    inputRef: Ref<RequestFieldHandle>;
    input: SecretRequestInput;
    hideLabel: boolean;
    value: string;
    disabled: boolean;
    isLast: boolean;
    onChange: (value: string) => void;
    onSubmit: () => void;
}): ReactElement {
    const theme = useTheme();
    const [revealed, setRevealed] = useState(false);
    return (
        <RequestField
            ref={inputRef}
            label={input.label}
            hideLabel={hideLabel}
            placeholder={input.placeholder}
            value={value}
            onChangeText={onChange}
            editable={!disabled}
            secureTextEntry={input.secret && !revealed}
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="off"
            // Keeps iOS from offering to save the value as a password.
            textContentType="oneTimeCode"
            returnKeyType={isLast ? "done" : "next"}
            submitBehavior={isLast ? "blurAndSubmit" : "submit"}
            onSubmitEditing={onSubmit}
            inputStyle={input.secret && styles.secretInput}
            accessory={
                input.secret ? (
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`${revealed ? "Hide" : "Show"} ${input.label}`}
                        disabled={disabled}
                        onPress={() => setRevealed((current) => !current)}
                        style={styles.reveal}>
                        <AppText
                            weight="medium"
                            style={[styles.revealText, { color: theme.accent }]}>
                            {revealed ? "Hide" : "Show"}
                        </AppText>
                    </Pressable>
                ) : null
            }
        />
    );
}

const styles = StyleSheet.create({
    text: { fontSize: TYPE.second, lineHeight: 21 },
    access: { alignSelf: "flex-start", marginTop: 3 },
    accessText: { fontSize: TYPE.caption, lineHeight: 18 },
    fields: { gap: 12, marginTop: 12 },
    footer: { gap: 8 },
    secretInput: { paddingRight: 66 },
    reveal: { minHeight: 44, paddingHorizontal: 14, justifyContent: "center" },
    revealText: { fontSize: TYPE.sm },
});
