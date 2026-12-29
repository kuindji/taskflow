import type { ReactElement, ReactNode } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";

import { useTheme } from "../theme/useTheme";
import { AppText } from "./AppText";
import { BottomDock } from "./Chrome";
import { GlassIconButton } from "./GlassSurface";
import { SPACING } from "./tokens";
import { TYPE } from "./type";

interface SheetHeaderProps {
    title: string;
    onClose?: () => void;
    /** For a view inside the sheet; takes the place of Close. */
    onBack?: () => void;
    closeDisabled?: boolean;
    right?: ReactNode;
}

/** Shared BearingKind modal sheet chrome: centered grabber pill + transparent header. */
export function SheetHeader({
    title,
    onClose,
    onBack,
    closeDisabled = false,
    right,
}: SheetHeaderProps): ReactElement {
    const theme = useTheme();
    return (
        <View style={styles.headerWrap}>
            <View style={[styles.grabber, { backgroundColor: theme.hairline }]} />
            <View style={styles.head}>
                <View style={styles.headSide}>
                    {onBack ? (
                        <GlassIconButton
                            icon="arrow"
                            turn="mirror"
                            size={36}
                            iconSize={16}
                            color={theme.foreground}
                            accessibilityLabel="Back"
                            onPress={onBack}
                        />
                    ) : onClose ? (
                        <GlassIconButton
                            icon="close"
                            size={36}
                            iconSize={16}
                            color={theme.foreground}
                            accessibilityLabel="Close"
                            disabled={closeDisabled}
                            onPress={onClose}
                        />
                    ) : null}
                </View>
                <AppText
                    weight="semibold"
                    numberOfLines={1}
                    style={[styles.headTitle, { color: theme.foreground }]}>
                    {title}
                </AppText>
                <View style={[styles.headSide, styles.headRight]}>{right}</View>
            </View>
        </View>
    );
}

interface SheetFooterProps {
    style?: StyleProp<ViewStyle>;
    children: ReactNode;
}

/** In-flow sheet CTA footer that the sheet's scrolled content fades out under. */
export function SheetFooter({ style, children }: SheetFooterProps): ReactElement {
    return (
        <BottomDock>
            <View style={[styles.footer, style]}>{children}</View>
        </BottomDock>
    );
}

const styles = StyleSheet.create({
    headerWrap: {
        alignItems: "center",
    },
    grabber: {
        width: 38,
        height: 4,
        borderRadius: 2,
        marginTop: SPACING.sm,
        marginBottom: SPACING.xs,
    },
    head: {
        width: "100%",
        flexDirection: "row",
        alignItems: "center",
        paddingHorizontal: SPACING.md,
        minHeight: 52,
    },
    headSide: {
        minWidth: 68,
        alignItems: "flex-start",
        justifyContent: "center",
    },
    headRight: {
        alignItems: "flex-end",
    },
    headTitle: {
        flex: 1,
        textAlign: "center",
        fontSize: TYPE.body,
        lineHeight: 22,
        paddingHorizontal: 6,
    },
    footer: {
        paddingHorizontal: SPACING.md,
        paddingTop: 10,
        paddingBottom: 14,
    },
});
