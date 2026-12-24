import {
    BROADCAST_UNAVAILABLE_TEXT,
    broadcastResultLines,
    broadcastTargetText,
} from "@taskflow/shared";
import { useBroadcast } from "@taskflow/session-ui/core";
import { useEffect, useState, type ReactElement } from "react";
import { KeyboardAvoidingView, Modal, Platform, ScrollView, StyleSheet } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useConnection } from "../connection/useConnection";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { Button } from "../ui/Button";
import { BOTTOM_SKIRT_HEIGHT } from "../ui/Chrome";
import { Field } from "../ui/Field";
import { SheetFooter, SheetHeader } from "../ui/SheetChrome";
import { SPACING } from "../ui/tokens";
import { TYPE } from "../ui/type";

/** Page sheet that sends one message to every running chat on the machine. */
export function BroadcastSheet(props: {
    open: boolean;
    machineLabel: string;
    onClose: () => void;
}): ReactElement {
    const theme = useTheme();
    const [sending, setSending] = useState(false);

    return (
        <Modal
            visible={props.open}
            animationType="slide"
            presentationStyle="pageSheet"
            onRequestClose={() => {
                if (!sending) props.onClose();
            }}>
            <SafeAreaView style={[styles.fill, { backgroundColor: theme.background }]}>
                <SheetHeader title="Broadcast" onClose={props.onClose} closeDisabled={sending} />
                <BroadcastForm
                    machineLabel={props.machineLabel}
                    onSendingChange={setSending}
                    onClose={props.onClose}
                />
            </SafeAreaView>
        </Modal>
    );
}

/** The modal unmounts it once it has slid away, so every opening starts empty. */
function BroadcastForm({
    machineLabel,
    onSendingChange,
    onClose,
}: {
    machineLabel: string;
    onSendingChange: (sending: boolean) => void;
    onClose: () => void;
}): ReactElement {
    const theme = useTheme();
    const { transport } = useConnection();
    const { text, setText, count, unavailable, sending, error, result, canSend, send } =
        useBroadcast(transport);

    useEffect(() => {
        onSendingChange(sending);
        return () => onSendingChange(false);
    }, [sending, onSendingChange]);

    let target = `Loading the chats on ${machineLabel}…`;
    if (!transport) target = `Not connected to ${machineLabel}`;
    else if (unavailable) target = BROADCAST_UNAVAILABLE_TEXT;
    else if (count !== null) target = broadcastTargetText(count, machineLabel);

    return (
        <KeyboardAvoidingView
            style={styles.fill}
            behavior={Platform.OS === "ios" ? "padding" : undefined}>
            <ScrollView
                contentContainerStyle={styles.body}
                keyboardShouldPersistTaps="handled"
                showsVerticalScrollIndicator={false}>
                {result ? (
                    broadcastResultLines(result).map((line, index) => (
                        <AppText key={index} style={[styles.line, { color: theme.foreground }]}>
                            {line}
                        </AppText>
                    ))
                ) : (
                    <>
                        <AppText style={[styles.line, { color: theme.mutedForeground }]}>
                            {target}
                        </AppText>
                        <Field
                            label="Message"
                            hideLabel
                            value={text}
                            onChangeText={setText}
                            editable={!sending}
                            autoFocus
                            autoCorrect
                            spellCheck
                            multiline
                            textAlignVertical="top"
                            placeholder="Message to every agent"
                            inputStyle={styles.textarea}
                        />
                        {error !== null ? (
                            <AppText
                                accessibilityRole="alert"
                                style={[styles.line, { color: theme.destructive }]}>
                                {error}
                            </AppText>
                        ) : null}
                    </>
                )}
            </ScrollView>
            <SheetFooter>
                {result ? (
                    <Button variant="primary" label="Done" onPress={onClose} />
                ) : (
                    <Button
                        variant="primary"
                        label={sending ? "Sending…" : "Send"}
                        disabled={!canSend}
                        onPress={send}
                    />
                )}
            </SheetFooter>
        </KeyboardAvoidingView>
    );
}

const styles = StyleSheet.create({
    fill: { flex: 1 },
    body: {
        paddingHorizontal: SPACING.md,
        paddingTop: SPACING.sm,
        paddingBottom: BOTTOM_SKIRT_HEIGHT + 20,
    },
    line: { fontSize: TYPE.second, lineHeight: 21, marginBottom: 10 },
    textarea: { minHeight: 120, maxHeight: 260, paddingTop: 12, paddingBottom: 12 },
});
