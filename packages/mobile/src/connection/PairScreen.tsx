import { parseMachineAddress, parsePairingLink } from "@taskflow/mobile-core";
import { useIsFocused } from "@react-navigation/native";
import { normalizePairCode } from "@taskflow/shared";
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from "expo-camera";
import { useEffect, useRef, useState, type ReactElement } from "react";
import { KeyboardAvoidingView, ScrollView, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { machineLabelFromOrigin } from "../lib/connection-controller";
import { formatPairCodeInput } from "../lib/pair-input";
import { pendingPairLink } from "../navigation/pending-pair-link";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { Button } from "../ui/Button";
import { Field } from "../ui/Field";
import { resolveGlassFallback, useGlassState } from "../ui/glass-surface-model";
import { GlassSurface } from "../ui/GlassSurface";
import { NavBar } from "../ui/NavBar";
import { PageBackdrop } from "../ui/PageBackdrop";
import { PenIcon } from "../ui/PenIcon";
import { RADIUS, SPACING } from "../ui/tokens";
import { TYPE } from "../ui/type";
import { useConnection } from "./useConnection";

const ADDRESS_HINT = "Use the machine's Tailscale name, like studio.tail1234.ts.net.";
const ADDRESS_OPTIONS = { allowLoopbackHttp: __DEV__ };

type Mode = "scan" | "manual" | "confirm";

/**
 * Pair a machine: scan its QR code, type the address and code, or confirm a `taskflow://pair`
 * link. A link never pairs by itself: it can come from anywhere, so it waits for one tap.
 */
export function PairScreen(props: {
    initial?: { origin?: string; code?: string; manual?: boolean };
    onBack?: () => void;
    onPaired: () => void;
    /** Before the first pairing the Machines screen, with its licenses link, isn't reachable. */
    onLicenses?: () => void;
}): ReactElement {
    const theme = useTheme();
    const { reduceTransparency } = useGlassState();
    const statusPillPalette = resolveGlassFallback(theme, reduceTransparency, "control");
    const { controller } = useConnection();
    const linked = props.initial?.origin && props.initial.code ? props.initial : null;
    const [mode, setMode] = useState<Mode>(
        linked ? "confirm" : props.initial?.manual ? "manual" : "scan",
    );
    const [address, setAddress] = useState(
        props.initial?.origin ? props.initial.origin.replace(/^https:\/\//, "") : "",
    );
    const [code, setCode] = useState(formatPairCodeInput(props.initial?.code ?? ""));
    const [busy, setBusy] = useState(false);
    /** After a failed scan the camera stops reading, so a spent code in view isn't resent. */
    const [scanPaused, setScanPaused] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [headerHeight, setHeaderHeight] = useState(0);
    const [permission, requestPermission] = useCameraPermissions();
    // A route pushed over this one (a pairing link) must not leave a live scanner behind it.
    const focused = useIsFocused();
    const mounted = useRef(true);
    useEffect(
        () => () => {
            mounted.current = false;
        },
        [],
    );

    // Ask only while the scanner is the visible screen, not under a pushed link confirmation.
    useEffect(() => {
        if (!focused || mode !== "scan") return;
        if (permission && !permission.granted && permission.canAskAgain) void requestPermission();
    }, [focused, mode, permission, requestPermission]);

    const pair = async (origin: string, pairCode: string) => {
        setBusy(true);
        setError(null);
        const result = await controller.pair(origin, pairCode);
        if (result.ok) pendingPairLink.markPaired({ origin, code: normalizePairCode(pairCode) });
        if (!mounted.current) return;
        setBusy(false);
        if (result.ok) {
            props.onPaired();
            return;
        }
        setError(result.message);
        setScanPaused(true);
    };

    const onScanned = (scan: BarcodeScanningResult) => {
        const target = parsePairingLink(scan.data, ADDRESS_OPTIONS);
        if (!target) {
            setError("That isn't a Taskflow pairing code.");
            setScanPaused(true);
            return;
        }
        void pair(target.origin, target.code);
    };

    const submitManual = () => {
        const origin = parseMachineAddress(address, ADDRESS_OPTIONS);
        if (!origin) {
            setError(ADDRESS_HINT);
            return;
        }
        void pair(origin, code);
    };

    const cameraDenied = permission !== null && !permission.granted && !permission.canAskAgain;
    const showManual = mode === "manual" || (mode === "scan" && cameraDenied);
    const cameraActive = Boolean(permission?.granted && focused);

    return (
        <SafeAreaView
            edges={["left", "right"]}
            style={[styles.screen, { backgroundColor: theme.background }]}>
            <PageBackdrop />
            <View style={styles.screen}>
                <KeyboardAvoidingView behavior="padding" style={styles.screen}>
                <ScrollView
                    contentContainerStyle={[styles.body, { paddingTop: headerHeight + 8 }]}
                    scrollIndicatorInsets={{ top: headerHeight }}
                    keyboardShouldPersistTaps="handled">
                    {mode === "confirm" && linked?.origin && linked.code ? (
                        <View style={[styles.confirmCard, { backgroundColor: theme.card }]}>
                            <View
                                style={[
                                    styles.confirmAvatar,
                                    { backgroundColor: theme.secondary },
                                ]}>
                                <PenIcon name="monitor" color={theme.accent} size={26} />
                            </View>
                            <AppText
                                weight="semibold"
                                style={[styles.confirmTitle, { color: theme.cardForeground }]}>
                                Pair {machineLabelFromOrigin(linked.origin)}
                            </AppText>
                            <AppText
                                style={[styles.confirmBody, { color: theme.mutedForeground }]}>
                                A link asked to pair this device with{" "}
                                <AppText
                                    mono
                                    style={[styles.originInline, { color: theme.cardForeground }]}>
                                    {linked.origin}
                                </AppText>
                                . Pair only if you opened it from Taskflow on that machine.
                            </AppText>
                            <View style={styles.confirmActions}>
                                <Button
                                    variant="primary"
                                    label={
                                        busy
                                            ? "Pairing…"
                                            : `Pair ${machineLabelFromOrigin(linked.origin)}`
                                    }
                                    disabled={busy}
                                    onPress={() => void pair(linked.origin ?? "", linked.code ?? "")}
                                />
                                {props.onBack ? (
                                    <Button
                                        variant="secondary"
                                        label="Cancel"
                                        disabled={busy}
                                        onPress={props.onBack}
                                    />
                                ) : (
                                    <Button
                                        variant="secondary"
                                        label="Type the code instead"
                                        disabled={busy}
                                        onPress={() => {
                                            setError(null);
                                            setMode("manual");
                                        }}
                                    />
                                )}
                            </View>
                        </View>
                    ) : showManual ? (
                        <>
                            {cameraDenied && mode === "scan" ? (
                                <AppText style={[styles.p, { color: theme.mutedForeground }]}>
                                    Camera access is off. Type the code instead.
                                </AppText>
                            ) : (
                                <AppText style={[styles.p, { color: theme.mutedForeground }]}>
                                    Settings, then Mobile Access, shows the address and a code that
                                    works for 5 minutes.
                                </AppText>
                            )}
                            <Field
                                label="Address"
                                code
                                value={address}
                                onChangeText={setAddress}
                                keyboardType="url"
                                autoCapitalize="none"
                                placeholder="studio.tail1234.ts.net"
                                textContentType="URL"
                            />
                            <Field
                                label="Code"
                                code
                                value={code}
                                onChangeText={(text) => setCode(formatPairCodeInput(text))}
                                autoCapitalize="characters"
                                placeholder="XXXX-XXXX"
                                returnKeyType="go"
                                onSubmitEditing={submitManual}
                                inputStyle={styles.codeInput}
                            />
                            <Button
                                variant="primary"
                                label={busy ? "Pairing…" : "Pair"}
                                disabled={busy || !address.trim() || code.length < 9}
                                onPress={submitManual}
                            />
                            {!cameraDenied ? (
                                <Button
                                    variant="ghost"
                                    icon="qr"
                                    label="Scan QR code instead"
                                    style={styles.gap}
                                    onPress={() => {
                                        setError(null);
                                        setMode("scan");
                                    }}
                                />
                            ) : null}
                        </>
                    ) : (
                        <>
                            <AppText style={[styles.p, { color: theme.mutedForeground }]}>
                                On the computer, open Taskflow, then Settings, then Mobile Access,
                                and scan the code shown there. You only do this once.
                            </AppText>
                            <View style={[styles.viewfinder, { backgroundColor: theme.card }]}>
                                {cameraActive ? (
                                    <CameraView
                                        style={StyleSheet.absoluteFill}
                                        facing="back"
                                        barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
                                        onBarcodeScanned={
                                            busy || scanPaused ? undefined : onScanned
                                        }
                                    />
                                ) : (
                                    <View style={styles.qrPlaceholder}>
                                        <PenIcon
                                            name="qr"
                                            color={theme.mutedForeground}
                                            size={44}
                                        />
                                    </View>
                                )}
                                <View pointerEvents="none" style={styles.reticleLayer}>
                                    <View
                                        style={[
                                            styles.reticle,
                                            styles.reticleTL,
                                            { borderColor: theme.accent },
                                        ]}
                                    />
                                    <View
                                        style={[
                                            styles.reticle,
                                            styles.reticleTR,
                                            { borderColor: theme.accent },
                                        ]}
                                    />
                                    <View
                                        style={[
                                            styles.reticle,
                                            styles.reticleBL,
                                            { borderColor: theme.accent },
                                        ]}
                                    />
                                    <View
                                        style={[
                                            styles.reticle,
                                            styles.reticleBR,
                                            { borderColor: theme.accent },
                                        ]}
                                    />
                                </View>
                                <GlassSurface style={styles.statusPill}>
                                    <AppText
                                        weight="medium"
                                        style={[
                                            styles.hint,
                                            { color: statusPillPalette.foregroundColor },
                                        ]}>
                                        {busy
                                            ? "Pairing…"
                                            : scanPaused
                                              ? "Paused"
                                              : "Looking for a Taskflow code"}
                                    </AppText>
                                </GlassSurface>
                            </View>
                            {scanPaused ? (
                                <Button
                                    variant="primary"
                                    icon="qr"
                                    label="Scan again"
                                    style={styles.gapBelow}
                                    onPress={() => {
                                        setError(null);
                                        setScanPaused(false);
                                    }}
                                />
                            ) : null}
                            <Button
                                variant="secondary"
                                label="Type the code instead"
                                onPress={() => {
                                    setError(null);
                                    setMode("manual");
                                }}
                            />
                        </>
                    )}
                    {error ? (
                        <View
                            accessibilityRole="alert"
                            style={[styles.errorCard, { backgroundColor: theme.destructiveTint }]}>
                            <PenIcon
                                name="warning"
                                color={theme.destructiveTintForeground}
                                size={16}
                            />
                            <AppText
                                style={[
                                    styles.errorText,
                                    { color: theme.destructiveTintForeground },
                                ]}>
                                {error}
                            </AppText>
                        </View>
                    ) : null}
                    {props.onLicenses ? (
                        <Button
                            variant="ghost"
                            label="Open source licenses"
                            style={styles.gap}
                            onPress={props.onLicenses}
                        />
                    ) : null}
                </ScrollView>
            </KeyboardAvoidingView>
                <NavBar
                    floating
                    onMeasuredHeight={setHeaderHeight}
                    title="Pair a machine"
                    onBack={props.onBack}
                />
            </View>
        </SafeAreaView>
    );
}

const RETICLE_INSET = 24;
const RETICLE_SIZE = 24;
const RETICLE_STROKE = 2.5;
const RETICLE_RADIUS = 6;

const styles = StyleSheet.create({
    screen: { flex: 1 },
    body: {
        paddingHorizontal: SPACING.md,
        paddingBottom: SPACING.xl,
    },
    p: { fontSize: TYPE.second, lineHeight: 22, marginBottom: 18 },
    codeInput: {
        textAlign: "center",
        letterSpacing: 3,
        fontSize: 18,
    },
    viewfinder: {
        height: 300,
        borderRadius: RADIUS.lg,
        marginBottom: 18,
        overflow: "hidden",
        alignItems: "center",
        justifyContent: "flex-end",
        paddingBottom: 16,
    },
    qrPlaceholder: {
        ...StyleSheet.absoluteFill,
        alignItems: "center",
        justifyContent: "center",
        paddingBottom: 24,
    },
    reticleLayer: {
        ...StyleSheet.absoluteFill,
    },
    reticle: {
        position: "absolute",
        width: RETICLE_SIZE,
        height: RETICLE_SIZE,
        opacity: 0.75,
    },
    reticleTL: {
        top: RETICLE_INSET,
        left: RETICLE_INSET,
        borderTopWidth: RETICLE_STROKE,
        borderLeftWidth: RETICLE_STROKE,
        borderTopLeftRadius: RETICLE_RADIUS,
    },
    reticleTR: {
        top: RETICLE_INSET,
        right: RETICLE_INSET,
        borderTopWidth: RETICLE_STROKE,
        borderRightWidth: RETICLE_STROKE,
        borderTopRightRadius: RETICLE_RADIUS,
    },
    reticleBL: {
        bottom: RETICLE_INSET + 36,
        left: RETICLE_INSET,
        borderBottomWidth: RETICLE_STROKE,
        borderLeftWidth: RETICLE_STROKE,
        borderBottomLeftRadius: RETICLE_RADIUS,
    },
    reticleBR: {
        bottom: RETICLE_INSET + 36,
        right: RETICLE_INSET,
        borderBottomWidth: RETICLE_STROKE,
        borderRightWidth: RETICLE_STROKE,
        borderBottomRightRadius: RETICLE_RADIUS,
    },
    statusPill: {
        borderRadius: RADIUS.pill,
        paddingHorizontal: 14,
        paddingVertical: 7,
    },
    hint: { fontSize: TYPE.caption, lineHeight: 18 },
    confirmCard: {
        borderRadius: RADIUS.md,
        padding: 20,
        alignItems: "center",
        gap: 10,
    },
    confirmAvatar: {
        width: 52,
        height: 52,
        borderRadius: 16,
        alignItems: "center",
        justifyContent: "center",
        marginBottom: 4,
    },
    confirmTitle: {
        fontSize: TYPE.lg,
        lineHeight: 26,
        textAlign: "center",
    },
    confirmBody: {
        fontSize: TYPE.second,
        lineHeight: 22,
        textAlign: "center",
    },
    originInline: {
        fontSize: TYPE.sm,
    },
    confirmActions: {
        width: "100%",
        gap: 10,
        marginTop: 8,
    },
    gap: { marginTop: 10 },
    gapBelow: { marginBottom: 10 },
    errorCard: {
        marginTop: 14,
        padding: 14,
        borderRadius: RADIUS.md,
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 10,
    },
    errorText: {
        flex: 1,
        fontSize: TYPE.sm,
        lineHeight: 20,
    },
});
