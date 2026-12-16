import { checkMobileProtocol } from "@taskflow/mobile-core";
import { useSdkSessionStore } from "@taskflow/session-ui/core";
import { bundledThemes, MOBILE_PROTOCOL_VERSION, type SystemInfo } from "@taskflow/shared";
import { getLoadedFonts } from "expo-font";
import { Component, type ReactElement, type ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { isNativeWebSocketAvailable } from "../native/websocket";
import { LoopbackPairCheck } from "./LoopbackPairCheck";
import { FONT_CODE } from "../theme/ThemeProvider";
import { useTheme } from "../theme/useTheme";

const STUB_INFO: SystemInfo = {
    editors: [],
    homedir: "/",
    schedulerEnabled: false,
    hostname: "gate",
    mobileProtocol: { current: MOBILE_PROTOCOL_VERSION, minSupported: MOBILE_PROTOCOL_VERSION },
};

function CheckRow(props: { label: string; ok: boolean; detail?: string }): ReactElement {
    const theme = useTheme();
    return (
        <View style={[styles.row, { backgroundColor: theme.card, borderColor: theme.hairline }]}>
            <View
                style={[
                    styles.dot,
                    { backgroundColor: props.ok ? theme.success : theme.destructive },
                ]}
            />
            <View style={styles.rowText}>
                <Text style={{ color: theme.cardForeground }}>{props.label}</Text>
                {props.detail ? (
                    <Text style={[styles.caption, { color: theme.mutedForeground }]}>
                        {props.detail}
                    </Text>
                ) : null}
            </View>
        </View>
    );
}

/** Calls a hook from the session store: an "Invalid hook call" here means two React copies. */
function SessionStoreCheck(): ReactElement {
    const sessions = useSdkSessionStore((s) => s.sessions);
    return (
        <CheckRow
            label="session-ui store hook"
            ok
            detail={`${Object.keys(sessions).length} sessions`}
        />
    );
}

class CheckBoundary extends Component<
    { label: string; children: ReactNode },
    { error: string | null }
> {
    state = { error: null };

    static getDerivedStateFromError(error: unknown) {
        return { error: error instanceof Error ? error.message : String(error) };
    }

    render(): ReactNode {
        if (this.state.error !== null) {
            return <CheckRow label={this.props.label} ok={false} detail={this.state.error} />;
        }
        return this.props.children;
    }
}

/** Dev-only proof that the toolchain works: workspace imports, one React, fonts, native modules. */
export function GateScreen(props: {
    themeId: string;
    onThemeChange: (id: string) => void;
}): ReactElement {
    const theme = useTheme();
    const verdict = checkMobileProtocol(STUB_INFO, MOBILE_PROTOCOL_VERSION);
    const monoLoaded = getLoadedFonts().includes(FONT_CODE);
    const cycleTheme = () => {
        const index = bundledThemes.findIndex((t) => t.id === props.themeId);
        props.onThemeChange(bundledThemes[(index + 1) % bundledThemes.length].id);
    };

    return (
        <SafeAreaView style={[styles.screen, { backgroundColor: theme.background }]}>
            <ScrollView contentContainerStyle={styles.content}>
                <Text style={[styles.title, { color: theme.foreground }]}>Toolchain gate</Text>
                <CheckRow
                    label="@taskflow/shared import"
                    ok={MOBILE_PROTOCOL_VERSION > 0}
                    detail={`MOBILE_PROTOCOL_VERSION ${MOBILE_PROTOCOL_VERSION}`}
                />
                <CheckRow
                    label="mobile-core protocol check"
                    ok={verdict === "ok"}
                    detail={verdict}
                />
                <CheckBoundary label="session-ui store hook">
                    <SessionStoreCheck />
                </CheckBoundary>
                <CheckRow
                    label="JetBrains Mono"
                    ok={monoLoaded}
                    detail={monoLoaded ? undefined : "font not registered"}
                />
                <Text style={[styles.mono, { color: theme.foreground, fontFamily: FONT_CODE }]}>
                    task/mobile-companion-app-plan {"=>"} 0O1lI
                </Text>
                <CheckRow label="native WebSocket module" ok={isNativeWebSocketAvailable()} />
                <LoopbackPairCheck />
                <Pressable
                    accessibilityRole="button"
                    onPress={cycleTheme}
                    style={[styles.button, { backgroundColor: theme.secondary }]}>
                    <Text style={{ color: theme.secondaryForeground }}>Theme: {props.themeId}</Text>
                </Pressable>
            </ScrollView>
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    screen: { flex: 1 },
    content: { padding: 16, gap: 8 },
    title: { fontSize: 22, fontWeight: "600", marginBottom: 8 },
    row: {
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        padding: 12,
        borderRadius: 10,
        borderWidth: StyleSheet.hairlineWidth,
    },
    rowText: { flex: 1, gap: 2 },
    dot: { width: 10, height: 10, borderRadius: 5 },
    caption: { fontSize: 13 },
    mono: { fontSize: 14, paddingVertical: 8 },
    button: { padding: 12, borderRadius: 10, alignItems: "center", marginTop: 8 },
});
