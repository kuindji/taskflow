import {
    buildPermissionConfigPatch,
    ensureConfigOptionPresent,
    resolvePermissionFieldValue,
    type SdkComposerConfigOptions,
} from "@taskflow/session-ui/core";
import type { SdkSessionConfig, SdkSessionSetConfigPayload } from "@taskflow/shared";
import type { ReactElement } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { Button } from "../ui/Button";
import { ListSection } from "../ui/ListSection";
import { PenIcon } from "../ui/PenIcon";
import { SheetHeader } from "../ui/SheetChrome";
import { RADIUS, SPACING } from "../ui/tokens";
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
    onCloseSession?: () => void;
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
        onCloseSession,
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
                            backgroundColor: theme.background,
                            paddingBottom: Math.max(insets.bottom, 12) + 8,
                        },
                    ]}>
                    <SheetHeader
                        title="Session options"
                        right={<Button size="sm" variant="subtle" label="Done" onPress={onClose} />}
                    />

                    <ScrollView
                        style={styles.scroll}
                        contentContainerStyle={styles.body}
                        showsVerticalScrollIndicator={false}>
                        {showModelSection ? (
                            <View style={styles.section}>
                                <View style={styles.sectionHead}>
                                    <AppText
                                        weight="semibold"
                                        style={[
                                            styles.sectionTitle,
                                            { color: theme.mutedForeground },
                                        ]}>
                                        Model
                                    </AppText>
                                    {modelsLoading ? (
                                        <AppText
                                            style={[
                                                styles.sectionMeta,
                                                { color: theme.mutedForeground },
                                            ]}>
                                            Loading…
                                        </AppText>
                                    ) : modelsError ? (
                                        <Pressable
                                            accessibilityRole="button"
                                            accessibilityLabel="Retry loading models"
                                            hitSlop={8}
                                            onPress={onRetryModels}>
                                            <AppText
                                                weight="semibold"
                                                style={[
                                                    styles.sectionRetry,
                                                    { color: theme.accent },
                                                ]}>
                                                Retry
                                            </AppText>
                                        </Pressable>
                                    ) : null}
                                </View>
                                {modelOptions.length > 0 ? (
                                    <View accessibilityRole="radiogroup" accessibilityLabel="Model">
                                        <ListSection>
                                            {modelOptions.map((opt) => {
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
                                                            active && {
                                                                backgroundColor: theme.selected,
                                                            },
                                                            disabled && styles.dim,
                                                        ]}>
                                                        <AppText
                                                            weight={active ? "semibold" : "regular"}
                                                            numberOfLines={1}
                                                            style={[
                                                                styles.modelLabel,
                                                                {
                                                                    color: active
                                                                        ? theme.selectedForeground
                                                                        : theme.cardForeground,
                                                                },
                                                            ]}>
                                                            {opt.label}
                                                        </AppText>
                                                        {active ? (
                                                            <PenIcon
                                                                name="check"
                                                                color={theme.accent}
                                                                size={15}
                                                            />
                                                        ) : null}
                                                    </Pressable>
                                                );
                                            })}
                                        </ListSection>
                                    </View>
                                ) : (
                                    <AppText
                                        style={[styles.hint, { color: theme.mutedForeground }]}>
                                        {modelsLoading
                                            ? "Loading models…"
                                            : "Couldn't load models."}
                                    </AppText>
                                )}
                            </View>
                        ) : null}

                        {effortOptions.length > 0 ? (
                            <View style={styles.section}>
                                <AppText
                                    weight="semibold"
                                    style={[styles.sectionTitle, { color: theme.mutedForeground }]}>
                                    Effort
                                </AppText>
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
                                                    {
                                                        backgroundColor: active
                                                            ? theme.accent
                                                            : theme.secondary,
                                                    },
                                                    disabled && styles.dim,
                                                ]}>
                                                <AppText
                                                    weight={active ? "semibold" : "medium"}
                                                    style={[
                                                        styles.chipText,
                                                        {
                                                            color: active
                                                                ? theme.accentForeground
                                                                : theme.secondaryForeground,
                                                        },
                                                    ]}>
                                                    {opt.label}
                                                </AppText>
                                            </Pressable>
                                        );
                                    })}
                                </View>
                            </View>
                        ) : null}

                        {permissionOptions.length > 0 ? (
                            <View style={styles.section}>
                                <AppText
                                    weight="semibold"
                                    style={[styles.sectionTitle, { color: theme.mutedForeground }]}>
                                    Permissions
                                </AppText>
                                <View
                                    accessibilityRole="radiogroup"
                                    accessibilityLabel="Permissions"
                                    style={styles.chips}>
                                    {permissionOptions.map((opt) => {
                                        const active = currentPermissionValue === opt.value;
                                        const isPlan = opt.value === "plan";
                                        const bg = active
                                            ? isPlan
                                                ? theme.planTint
                                                : theme.accent
                                            : theme.secondary;
                                        const fg = active
                                            ? isPlan
                                                ? theme.planAccent
                                                : theme.accentForeground
                                            : theme.secondaryForeground;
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
                                                    { backgroundColor: bg },
                                                    disabled && styles.dim,
                                                ]}>
                                                <AppText
                                                    weight={active ? "semibold" : "medium"}
                                                    style={[styles.chipText, { color: fg }]}>
                                                    {opt.label}
                                                </AppText>
                                            </Pressable>
                                        );
                                    })}
                                </View>
                            </View>
                        ) : null}

                        {error ? (
                            <View
                                accessibilityRole="alert"
                                style={[
                                    styles.errorCard,
                                    { backgroundColor: theme.destructiveTint },
                                ]}>
                                <PenIcon name="warning" color={theme.ansiRed} size={15} />
                                <AppText
                                    style={[
                                        styles.error,
                                        { color: theme.destructiveTintForeground },
                                    ]}>
                                    {error}
                                </AppText>
                            </View>
                        ) : null}

                        {onCloseSession ? (
                            <View
                                style={[styles.dangerSection, { borderTopColor: theme.hairline }]}>
                                <Button
                                    variant="danger"
                                    label="Close session"
                                    onPress={onCloseSession}
                                />
                            </View>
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
        borderTopLeftRadius: RADIUS.lg,
        borderTopRightRadius: RADIUS.lg,
        overflow: "hidden",
    },
    scroll: { flexGrow: 0 },
    body: { paddingHorizontal: SPACING.md, paddingTop: SPACING.sm, paddingBottom: 16, gap: 18 },
    section: { gap: 8 },
    sectionHead: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingHorizontal: 2,
    },
    sectionTitle: {
        fontSize: TYPE.caption,
        paddingHorizontal: 2,
    },
    sectionMeta: { fontSize: TYPE.caption },
    sectionRetry: { fontSize: TYPE.caption },
    modelRow: {
        minHeight: 46,
        paddingHorizontal: 16,
        paddingVertical: 11,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 10,
    },
    modelLabel: { flex: 1, fontSize: TYPE.second },
    chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    chip: {
        minHeight: 38,
        paddingHorizontal: 16,
        paddingVertical: 8,
        borderRadius: RADIUS.pill,
        justifyContent: "center",
    },
    chipText: { fontSize: TYPE.caption },
    hint: { fontSize: TYPE.caption, paddingHorizontal: 2 },
    errorCard: {
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        padding: 14,
        borderRadius: RADIUS.md,
    },
    error: { flex: 1, fontSize: TYPE.caption, lineHeight: 18 },
    dangerSection: {
        borderTopWidth: StyleSheet.hairlineWidth,
        paddingTop: 14,
    },
    dim: { opacity: 0.5 },
});
