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
    mixColors,
    secretRequestInputs,
    secretRequestReasonParts,
    type SdkSecretRequestItem,
    type SecretRequestInput,
    type SecretRequestReply,
} from "@taskflow/shared";
import {
    memo,
    useEffect,
    useRef,
    useState,
    type ComponentRef,
    type ReactElement,
    type Ref,
} from "react";
import {
    Alert,
    Keyboard,
    Linking,
    Pressable,
    StyleSheet,
    View,
    type TextInput,
} from "react-native";

import { EMPTY_SECRET_CARD } from "../lib/session-ui-state";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { Button } from "../ui/Button";
import { Field } from "../ui/Field";
import { PenIcon } from "../ui/PenIcon";
import { RADIUS } from "../ui/tokens";
import { TYPE } from "../ui/type";
import { useSessionActions } from "./SessionContexts";
import { sessionUi, useSessionUi } from "./session-ui-store";

type InputHandle = ComponentRef<typeof TextInput>;

/** An agent's request for a key, or an answer to one that may not have arrived. */
export const SecretRequestCard = memo(function SecretRequestCard(props: {
    request: SdkSecretRequestItem;
}): ReactElement {
    const theme = useTheme();
    const { sessionKey, answerSecret, scrollToRequest } = useSessionActions();
    const { request } = props;
    const cardKey = secretCardKey(request);
    // The typed text lives outside the row: the list drops rows that scroll away.
    const { draft, sending, error } = useSessionUi(
        sessionKey,
        (ui) => ui.secrets[cardKey] ?? EMPTY_SECRET_CARD,
    );
    const inputRefs = useRef<(InputHandle | null)[]>([]);
    const fieldTops = useRef<number[]>([]);
    const [focusedField, setFocusedField] = useState<number | null>(null);

    // A card with many fields is taller than the room the keyboard leaves.
    useEffect(() => {
        if (focusedField === null) return undefined;
        const show = () => scrollToRequest(request.id, fieldTops.current[focusedField] ?? 0);
        if (Keyboard.isVisible()) show();
        const shown = Keyboard.addListener("keyboardDidShow", show);
        return () => shown.remove();
    }, [focusedField, request.id, scrollToRequest]);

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

    return (
        <View
            accessibilityLabel={`Key request: ${request.label}`}
            style={[styles.card, { backgroundColor: theme.questionTint }]}>
            <View style={styles.kickerRow}>
                <PenIcon name="help" color={theme.questionAccent} size={14} />
                <AppText weight="semibold" style={[styles.kicker, { color: theme.questionAccent }]}>
                    {isUnconfirmed ? "Your answer" : "Needs a key"}
                </AppText>
                {isUnconfirmed ? null : (
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={SECRET_ACCESS_LABEL}
                        hitSlop={12}
                        onPress={() => Alert.alert(SECRET_ACCESS_LABEL, `${SECRET_ACCESS_NOTE}.`)}>
                        <AppText style={[styles.access, { color: theme.mutedForeground }]}>
                            {SECRET_ACCESS_LABEL}
                        </AppText>
                    </Pressable>
                )}
            </View>
            <AppText weight="semibold" style={[styles.title, { color: theme.foreground }]}>
                {request.label}
            </AppText>
            {isUnconfirmed ? (
                <AppText style={[styles.text, { color: theme.foreground }]}>
                    {SECRET_UNCONFIRMED_TEXT}
                </AppText>
            ) : (
                <>
                    <Reason request={request} />
                    {inputs.map((input, index) => {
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
                                onChange={(value) =>
                                    sessionUi.typeSecret(sessionKey, cardKey, input.key, value)
                                }
                                onTop={(top) => {
                                    fieldTops.current[index] = top;
                                }}
                                onFocus={() => setFocusedField(index)}
                                onBlur={() =>
                                    setFocusedField((current) =>
                                        current === index ? null : current,
                                    )
                                }
                                onSubmit={
                                    isLast ? save : () => inputRefs.current[index + 1]?.focus()
                                }
                            />
                        );
                    })}
                </>
            )}
            {/* Above the buttons: below them it could be out of view. */}
            {error !== null ? (
                <AppText
                    accessibilityRole="alert"
                    style={[styles.error, { color: theme.destructive }]}>
                    {error}
                </AppText>
            ) : null}
            <View style={styles.actions}>
                <Button
                    size="sm"
                    label={isUnconfirmed ? "Send again" : "Save"}
                    variant="primary"
                    disabled={sending || (!isUnconfirmed && !canSave)}
                    onPress={isUnconfirmed ? () => void send({ type: "resend" }) : save}
                />
                <Button
                    size="sm"
                    label={isUnconfirmed ? "Dismiss" : "Decline"}
                    variant="subtle"
                    disabled={sending}
                    onPress={() => void send({ type: isUnconfirmed ? "dismiss" : "decline" })}
                />
            </View>
        </View>
    );
});

function Reason(props: { request: SdkSecretRequestItem }): ReactElement {
    const theme = useTheme();
    const { before, link, after } = secretRequestReasonParts(props.request);
    return (
        <AppText selectable style={[styles.text, { color: theme.foreground }]}>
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
    onTop,
    onFocus,
    onBlur,
    onChange,
    onSubmit,
}: {
    inputRef: Ref<InputHandle>;
    input: SecretRequestInput;
    hideLabel: boolean;
    value: string;
    disabled: boolean;
    isLast: boolean;
    /** Where the field starts in the card. */
    onTop: (top: number) => void;
    onFocus: () => void;
    onBlur: () => void;
    onChange: (value: string) => void;
    onSubmit: () => void;
}): ReactElement {
    const theme = useTheme();
    const [revealed, setRevealed] = useState(false);
    return (
        <View onLayout={(event) => onTop(event.nativeEvent.layout.y)}>
            <Field
                ref={inputRef}
                label={input.label}
                hideLabel={hideLabel}
                placeholder={input.placeholder}
                placeholderTextColor={theme.mutedForeground}
                value={value}
                onChangeText={onChange}
                onFocus={onFocus}
                onBlur={onBlur}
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
                containerStyle={styles.field}
                inputStyle={[
                    { backgroundColor: mixColors(theme.background, theme.questionTint, 0.68) },
                    input.secret && styles.secretInput,
                ]}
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
                                style={[styles.revealText, { color: theme.questionAccent }]}>
                                {revealed ? "Hide" : "Show"}
                            </AppText>
                        </Pressable>
                    ) : null
                }
            />
        </View>
    );
}

const styles = StyleSheet.create({
    card: {
        marginHorizontal: 16,
        marginVertical: 6,
        padding: 16,
        borderRadius: RADIUS.md,
        gap: 10,
    },
    kickerRow: { flexDirection: "row", alignItems: "center", gap: 6 },
    kicker: { flex: 1, fontSize: 12.5, lineHeight: 16 },
    access: { fontSize: TYPE.xs, lineHeight: 16 },
    title: { fontSize: TYPE.md, lineHeight: 22 },
    text: { fontSize: TYPE.second, lineHeight: 21 },
    field: { marginBottom: 0 },
    secretInput: { paddingRight: 68 },
    reveal: { minHeight: 44, paddingHorizontal: 15, justifyContent: "center" },
    revealText: { fontSize: TYPE.sm },
    actions: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 2 },
    error: { fontSize: TYPE.caption, lineHeight: 18 },
});
