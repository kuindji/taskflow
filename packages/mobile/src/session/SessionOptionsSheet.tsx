import {
    buildPermissionConfigPatch,
    ensureConfigOptionPresent,
    resolvePermissionFieldValue,
    type SdkComposerConfigOptions,
} from "@taskflow/session-ui/core";
import type { SdkSessionConfig, SdkSessionSetConfigPayload } from "@taskflow/shared";
import type { ReactElement } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useTheme } from "../theme/useTheme";
import { TextButton } from "../ui/Button";
import { TYPE } from "../ui/type";

export type MobileConfigPatch = Omit<SdkSessionSetConfigPayload, "sessionId">;

export interface SessionOptionsSheetProps {
    visible: boolean;
    disabled: boolean;
    config: SdkSessionConfig | undefined;
    configOptions: SdkComposerConfigOptions | undefined;
    modelsLoading: boolean;
    modelsError: boolean;
    error: string | null;
    onRetryModels: () => void;
    onSetConfig: (patch: MobileConfigPatch) => void;
    onClose: () => void;
}

/** Bottom sheet for changing live SDK session agent settings (model, effort, permissions). */
export function SessionOptionsSheet(props: SessionOptionsSheetProps): ReactElement {
    const theme = useTheme();
    const insets = useSafeAreaInsets();
    const {
        visible,
        disabled,
        config,
        configOptions,
        modelsLoading,
        modelsError,
        error,
        onRetryModels,
        onSetConfig,
        onClose,
    } = props;

    const permissionField = configOptions?.permissionField ?? "permissionMode";
    const currentPermissionValue = resolvePermissionFieldValue(
        config,
        permissionField,
        configOptions?.permissionModes,
    );
    const modelOptions = ensureConfigOptionPresent(configOptions?.models, config?.model);
    const effortOptions = ensureConfigOptionPresent(configOptions?.efforts, config?.effort);
    const permissionOptions = ensureConfigOptionPresent(
        configOptions?.permissionModes,
        currentPermissionValue,
    );
    const showModelSection = modelOptions.length > 0 || modelsLoading || modelsError;

    return (
        <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
            <View style={styles.root}>
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Close session options"
                    onPress={onClose}
                    style={styles.backdrop}
                />
                <View
                    style={[
                        styles.sheet,
                        {
                            backgroundColor: theme.card,
                            borderColor: theme.hairline,
                            paddingBottom: Math.max(insets.bottom, 12) + 8,
                        },
                    ]}>
                    <View style={[styles.head, { borderBottomColor: theme.hairline }]}>
                        <View style={styles.headSide} />
                        <Text style={[styles.headTitle, { color: theme.cardForeground }]}>
                            Session options
                        </Text>
                        <View style={[styles.headSide, styles.headRight]}>
                            <TextButton label="Done" onPress={onClose} />
                        </View>
                    </View>

                    <ScrollView
                        style={styles.scroll}
                        contentContainerStyle={styles.body}
                        showsVerticalScrollIndicator={false}>
                        {showModelSection ? (
                            <View style={styles.section}>
                                <View style={styles.sectionHead}>
                                    <Text
                                        style={[
                                            styles.sectionTitle,
                                            { color: theme.mutedForeground },
                                        ]}>
                                        MODEL
                                    </Text>
                                    {modelsLoading ? (
                                        <Text
                                            style={[
                                                styles.sectionMeta,
                                                { color: theme.mutedForeground },
                                            ]}>
                                            Loading…
                                        </Text>
                                    ) : modelsError ? (
                                        <Pressable
                                            accessibilityRole="button"
                                            accessibilityLabel="Retry loading models"
                                            hitSlop={8}
                                            onPress={onRetryModels}>
                                            <Text
                                                style={[
                                                    styles.sectionRetry,
                                                    { color: theme.chatAccent },
                                                ]}>
                                                Retry
                                            </Text>
                                        </Pressable>
                                    ) : null}
                                </View>
                                {modelOptions.length > 0 ? (
                                    <View
                                        accessibilityRole="radiogroup"
                                        accessibilityLabel="Model"
                                        style={[
                                            styles.modelList,
                                            {
                                                backgroundColor: theme.background,
                                                borderColor: theme.hairline,
                                            },
                                        ]}>
                                        {modelOptions.map((opt, index) => {
                                            const active = config?.model === opt.value;
                                            return (
                                                <Pressable
                                                    key={opt.value}
                                                    accessibilityRole="radio"
                                                    accessibilityState={{
                                                        checked: active,
                                                        disabled,
                                                    }}
                                                    disabled={disabled}
                                                    onPress={() =>
                                                        onSetConfig({ model: opt.value })
                                                    }
                                                    style={[
                                                        styles.modelRow,
                                                        index > 0 && {
                                                            borderTopWidth:
                                                                StyleSheet.hairlineWidth,
                                                            borderTopColor: theme.hairline,
                                                        },
                                                        active && {
                                                            backgroundColor: theme.selected,
                                                        },
                                                        disabled && styles.dim,
                                                    ]}>
                                                    <Text
                                                        numberOfLines={1}
                                                        style={[
                                                            styles.modelLabel,
                                                            { color: theme.foreground },
                                                            active && styles.activeText,
                                                        ]}>
                                                        {opt.label}
                                                    </Text>
                                                    {active ? (
                                                        <Text
                                                            style={[
                                                                styles.check,
                                                                { color: theme.chatAccent },
                                                            ]}>
                                                            ✓
                                                        </Text>
                                                    ) : null}
                                                </Pressable>
                                            );
                                        })}
                                    </View>
                                ) : (
                                    <Text style={[styles.hint, { color: theme.mutedForeground }]}>
                                        {modelsLoading
                                            ? "Loading models…"
                                            : "Couldn't load models."}
                                    </Text>
                                )}
                            </View>
                        ) : null}

                        {effortOptions.length > 0 ? (
                            <View style={styles.section}>
                                <Text
                                    style={[styles.sectionTitle, { color: theme.mutedForeground }]}>
                                    EFFORT
                                </Text>
                                <View
                                    accessibilityRole="radiogroup"
                                    accessibilityLabel="Effort"
                                    style={styles.chips}>
                                    {effortOptions.map((opt) => {
                                        const active = config?.effort === opt.value;
                                        return (
                                            <Pressable
                                                key={opt.value}
                                                accessibilityRole="radio"
                                                accessibilityState={{
                                                    checked: active,
                                                    disabled,
                                                }}
                                                disabled={disabled}
                                                onPress={() => onSetConfig({ effort: opt.value })}
                                                style={[
                                                    styles.chip,
                                                    active
                                                        ? {
                                                              backgroundColor: theme.selected,
                                                              borderColor: theme.accent,
                                                          }
                                                        : {
                                                              backgroundColor: theme.background,
                                                              borderColor: theme.hairline,
                                                          },
                                                    disabled && styles.dim,
                                                ]}>
                                                <Text
                                                    style={[
                                                        styles.chipText,
                                                        {
                                                            color: active
                                                                ? theme.foreground
                                                                : theme.mutedForeground,
                                                        },
                                                        active && styles.activeText,
                                                    ]}>
                                                    {opt.label}
                                                </Text>
                                            </Pressable>
                                        );
                                    })}
                                </View>
                            </View>
                        ) : null}

                        {permissionOptions.length > 0 ? (
                            <View style={styles.section}>
                                <Text
                                    style={[styles.sectionTitle, { color: theme.mutedForeground }]}>
                                    PERMISSIONS
                                </Text>
                                <View
                                    accessibilityRole="radiogroup"
                                    accessibilityLabel="Permissions"
                                    style={styles.chips}>
                                    {permissionOptions.map((opt) => {
                                        const active = currentPermissionValue === opt.value;
                                        const isPlan = opt.value === "plan";
                                        return (
                                            <Pressable
                                                key={opt.value}
                                                accessibilityRole="radio"
                                                accessibilityState={{
                                                    checked: active,
                                                    disabled,
                                                }}
                                                disabled={disabled}
                                                onPress={() =>
                                                    onSetConfig(
                                                        buildPermissionConfigPatch(
                                                            permissionField,
                                                            opt.value,
                                                        ),
                                                    )
                                                }
                                                style={[
                                                    styles.chip,
                                                    active
                                                        ? isPlan
                                                            ? {
                                                                  backgroundColor: theme.planTint,
                                                                  borderColor: theme.planBorder,
                                                              }
                                                            : {
                                                                  backgroundColor: theme.selected,
                                                                  borderColor: theme.accent,
                                                              }
                                                        : {
                                                              backgroundColor: theme.background,
                                                              borderColor: theme.hairline,
                                                          },
                                                    disabled && styles.dim,
                                                ]}>
                                                <Text
                                                    style={[
                                                        styles.chipText,
                                                        {
                                                            color: active
                                                                ? isPlan
                                                                    ? theme.planAccent
                                                                    : theme.foreground
                                                                : theme.mutedForeground,
                                                        },
                                                        active && styles.activeText,
                                                    ]}>
                                                    {opt.label}
                                                </Text>
                                            </Pressable>
                                        );
                                    })}
                                </View>
                            </View>
                        ) : null}

                        {error ? (
                            <Text
                                accessibilityRole="alert"
                                style={[styles.error, { color: theme.destructive }]}>
                                {error}
                            </Text>
                        ) : null}
                    </ScrollView>
                </View>
            </View>
        </Modal>
    );
}

const styles = StyleSheet.create({
    root: { flex: 1, justifyContent: "flex-end" },
    backdrop: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(0, 0, 0, 0.35)" },
    sheet: {
        maxHeight: "78%",
        borderTopLeftRadius: 18,
        borderTopRightRadius: 18,
        borderTopWidth: StyleSheet.hairlineWidth,
        overflow: "hidden",
    },
    head: {
        flexDirection: "row",
        alignItems: "center",
        paddingHorizontal: 16,
        minHeight: 48,
        borderBottomWidth: StyleSheet.hairlineWidth,
    },
    headSide: { width: 64 },
    headRight: { alignItems: "flex-end" },
    headTitle: { flex: 1, textAlign: "center", fontSize: TYPE.body, fontWeight: "600" },
    scroll: { flexGrow: 0 },
    body: { padding: 16, gap: 18 },
    section: { gap: 8 },
    sectionHead: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
    },
    sectionTitle: {
        fontSize: 11,
        fontWeight: "600",
        letterSpacing: 0.6,
    },
    sectionMeta: { fontSize: TYPE.caption },
    sectionRetry: { fontSize: TYPE.caption, fontWeight: "600" },
    modelList: {
        borderRadius: 12,
        borderWidth: StyleSheet.hairlineWidth,
        overflow: "hidden",
    },
    modelRow: {
        minHeight: 42,
        paddingHorizontal: 14,
        paddingVertical: 10,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 10,
    },
    modelLabel: { flex: 1, fontSize: TYPE.second },
    check: { fontSize: TYPE.second, fontWeight: "700" },
    chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    chip: {
        minHeight: 36,
        paddingHorizontal: 12,
        paddingVertical: 7,
        borderRadius: 10,
        borderWidth: 1,
        justifyContent: "center",
    },
    chipText: { fontSize: TYPE.caption, fontWeight: "500" },
    activeText: { fontWeight: "600" },
    hint: { fontSize: TYPE.caption },
    error: { fontSize: TYPE.caption },
    dim: { opacity: 0.5 },
});
