import type { ReactElement } from "react";
import { StyleSheet, View } from "react-native";

/** Crisp hairline chevron pointing right (or down when `rotated`). */
export function ChevronIcon(props: {
    color: string;
    size?: number;
    rotated?: boolean;
}): ReactElement {
    const size = props.size ?? 8;
    return (
        <View
            style={[
                styles.chevron,
                {
                    width: size,
                    height: size,
                    borderColor: props.color,
                    transform: [{ rotate: props.rotated ? "45deg" : "-45deg" }],
                },
            ]}
        />
    );
}

/** Crisp geometric plus icon. */
export function PlusIcon(props: { color: string; size?: number }): ReactElement {
    const size = props.size ?? 18;
    const thickness = 2;
    return (
        <View style={[styles.iconBox, { width: size, height: size }]}>
            <View
                style={[
                    styles.bar,
                    { width: size, height: thickness, backgroundColor: props.color },
                ]}
            />
            <View
                style={[
                    styles.bar,
                    { width: thickness, height: size, backgroundColor: props.color },
                ]}
            />
        </View>
    );
}

/** Minimal desktop/machine monitor icon matching `previews/claude/`. */
export function MachinesIcon(props: { color: string }): ReactElement {
    return (
        <View style={styles.monitorBox}>
            <View style={[styles.monitorScreen, { borderColor: props.color }]} />
            <View style={[styles.monitorStem, { backgroundColor: props.color }]} />
            <View style={[styles.monitorBase, { backgroundColor: props.color }]} />
        </View>
    );
}

/** Minimal geometric git-branch icon (two nodes, stem, forked branch). */
export function BranchIcon(props: { color: string; size?: number }): ReactElement {
    const size = props.size ?? 12;
    const scale = size / 12;
    return (
        <View style={[styles.branchBox, { width: size, height: size }]}>
            {/* Top-left node */}
            <View
                style={[
                    styles.branchDot,
                    {
                        top: 1 * scale,
                        left: 1.5 * scale,
                        width: 3.5 * scale,
                        height: 3.5 * scale,
                        borderRadius: 2 * scale,
                        borderColor: props.color,
                    },
                ]}
            />
            {/* Bottom-left node */}
            <View
                style={[
                    styles.branchDot,
                    {
                        bottom: 1 * scale,
                        left: 1.5 * scale,
                        width: 3.5 * scale,
                        height: 3.5 * scale,
                        borderRadius: 2 * scale,
                        borderColor: props.color,
                    },
                ]}
            />
            {/* Vertical trunk */}
            <View
                style={[
                    styles.branchLine,
                    {
                        top: 4 * scale,
                        bottom: 4 * scale,
                        left: 2.75 * scale,
                        width: 1.2 * scale,
                        backgroundColor: props.color,
                    },
                ]}
            />
            {/* Top-right node */}
            <View
                style={[
                    styles.branchDot,
                    {
                        top: 2.5 * scale,
                        right: 1 * scale,
                        width: 3.5 * scale,
                        height: 3.5 * scale,
                        borderRadius: 2 * scale,
                        borderColor: props.color,
                    },
                ]}
            />
            {/* Diagonal branch connector */}
            <View
                style={[
                    styles.branchLine,
                    {
                        top: 5.2 * scale,
                        left: 3.4 * scale,
                        width: 5.5 * scale,
                        height: 1.2 * scale,
                        backgroundColor: props.color,
                        transform: [{ rotate: "-32deg" }],
                    },
                ]}
            />
        </View>
    );
}

const styles = StyleSheet.create({
    chevron: {
        borderRightWidth: 1.75,
        borderBottomWidth: 1.75,
        borderRadius: 1,
    },
    iconBox: { alignItems: "center", justifyContent: "center" },
    bar: { position: "absolute", borderRadius: 1 },
    monitorBox: { width: 20, height: 18, alignItems: "center", justifyContent: "center" },
    monitorScreen: { width: 18, height: 12, borderWidth: 1.75, borderRadius: 3 },
    monitorStem: { width: 2, height: 2.5 },
    monitorBase: { width: 9, height: 1.75, borderRadius: 1 },
    branchBox: { position: "relative" },
    branchDot: { position: "absolute", borderWidth: 1.2 },
    branchLine: { position: "absolute" },
});
