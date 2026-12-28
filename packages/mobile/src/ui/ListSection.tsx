import { Children, Fragment, isValidElement, type ReactElement, type ReactNode } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";

import { useTheme } from "../theme/useTheme";
import { AppText } from "./AppText";
import { RADIUS, SPACING } from "./tokens";
import { TYPE } from "./type";

export interface ListSectionProps {
    /** Optional section heading (`Rubik-SemiBold`, `13 pt`, muted). */
    title?: string;
    /** Shown at the far end of the title's line. */
    titleAccessory?: ReactNode;
    /** Optional footer caption rendered beneath the grouped card (`12 pt`, muted). */
    footer?: string;
    /** Leading inset in points for internal hairline row dividers (default `16`). */
    dividerInset?: number;
    style?: StyleProp<ViewStyle>;
    cardStyle?: StyleProp<ViewStyle>;
    children: ReactNode;
}

/**
 * BearingKind grouped list container: borderless `18 pt` `theme.card` surface with
 * optional heading, subtle internal row dividers, and optional footer caption.
 */
export function ListSection({
    title,
    titleAccessory,
    footer,
    dividerInset = SPACING.md,
    style,
    cardStyle,
    children,
}: ListSectionProps): ReactElement {
    const theme = useTheme();
    const items = Children.toArray(children);

    return (
        <View style={style}>
            {title ? (
                <View style={styles.titleRow}>
                    <AppText
                        weight="semibold"
                        style={[styles.title, { color: theme.mutedForeground }]}>
                        {title}
                    </AppText>
                    {titleAccessory}
                </View>
            ) : null}
            <View style={[styles.card, { backgroundColor: theme.card }, cardStyle]}>
                {items.map((child, index) => (
                    // By its own key, so a row that moves keeps its state.
                    <Fragment key={isValidElement(child) ? child.key : index}>
                        {index > 0 ? (
                            <View
                                style={[
                                    styles.divider,
                                    {
                                        backgroundColor: theme.hairline,
                                        marginLeft: dividerInset,
                                    },
                                ]}
                            />
                        ) : null}
                        {child}
                    </Fragment>
                ))}
            </View>
            {footer ? (
                <AppText style={[styles.footer, { color: theme.mutedForeground }]}>
                    {footer}
                </AppText>
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create({
    titleRow: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: SPACING.sm,
        marginBottom: SPACING.sm,
        paddingHorizontal: SPACING.xs,
    },
    title: { fontSize: TYPE.caption, flexShrink: 1 },
    card: {
        borderRadius: RADIUS.md,
        overflow: "hidden",
    },
    divider: {
        height: StyleSheet.hairlineWidth,
    },
    footer: {
        fontSize: TYPE.xs,
        lineHeight: 16,
        marginTop: SPACING.sm,
        paddingHorizontal: SPACING.xs,
    },
});
