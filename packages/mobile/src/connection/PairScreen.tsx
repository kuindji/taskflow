import { parseMachineAddress, parsePairingLink } from "@taskflow/mobile-core";
import { useIsFocused } from "@react-navigation/native";
import { normalizePairCode } from "@taskflow/shared";
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from "expo-camera";
import { useEffect, useRef, useState, type ReactElement } from "react";
import { KeyboardAvoidingView, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { machineLabelFromOrigin } from "../lib/connection-controller";
import { pendingPairLink } from "../navigation/pending-pair-link";
import { formatPairCodeInput } from "../lib/pair-input";
import { useTheme } from "../theme/useTheme";
import { Button } from "../ui/Button";
import { Field } from "../ui/Field";
import { NavBar } from "../ui/NavBar";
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

    return (
        <SafeAreaView style={[styles.screen, { backgroundColor: theme.background }]}>
            {props.onBack ? <NavBar onBack={props.onBack} /> : null}
            <KeyboardAvoidingView behavior="padding" style={styles.screen}>
                <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
                    <Text style={[styles.h1, { color: theme.foreground }]}>
                        {mode === "confirm" && linked?.origin
                            ? `Pair ${machineLabelFromOrigin(linked.origin)}`
                            : "Pair a machine"}
                    </Text>
                    {mode === "confirm" && linked?.origin && linked.code ? (
                        <>
                            <Text style={[styles.p, { color: theme.mutedForeground }]}>
                                A link asked to pair this device with {linked.origin}. Pair only if
                                you opened it from Taskflow on that machine.
                            </Text>
                            <Button
                                variant="primary"
                                label={`Pair ${machineLabelFromOrigin(linked.origin)}`}
                                disabled={busy}
                                onPress={() => void pair(linked.origin ?? "", linked.code ?? "")}
                            />
                        </>
                    ) : showManual ? (
                        <>
                            {cameraDenied && mode === "scan" ? (
                                <Text style={[styles.p, { color: theme.mutedForeground }]}>
                                    Camera access is off. Type the code instead.
                                </Text>
                            ) : (
                                <Text style={[styles.p, { color: theme.mutedForeground }]}>
                                    Settings, then Mobile Access, shows the address and a code that
                                    works for 5 minutes.
                                </Text>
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
                            />
                            <Button
                                variant="primary"
                                label="Pair"
                                disabled={busy || !address.trim() || code.length < 9}
                                onPress={submitManual}
                            />
                            {!cameraDenied ? (
                                <Button
                                    variant="ghost"
                                    label="Scan instead"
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
                            <Text style={[styles.p, { color: theme.mutedForeground }]}>
                                On the computer, open Taskflow, then Settings, then Mobile Access,
                                and scan the code shown there. You only do this once.
                            </Text>
                            <View style={[styles.viewfinder, { backgroundColor: theme.card }]}>
                                {permission?.granted && focused ? (
                                    <CameraView
                                        style={StyleSheet.absoluteFill}
                                        facing="back"
                                        barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
                                        onBarcodeScanned={
                                            busy || scanPaused ? undefined : onScanned
                                        }
                                    />
                                ) : null}
                                <Text style={[styles.hint, { color: theme.foreground }]}>
                                    {busy
                                        ? "Pairing…"
                                        : scanPaused
                                          ? "Paused"
                                          : "Looking for a Taskflow code"}
                                </Text>
                            </View>
                            {scanPaused ? (
                                <Button
                                    variant="primary"
                                    label="Scan again"
                                    style={styles.gapBelow}
                                    onPress={() => {
                                        setError(null);
                                        setScanPaused(false);
                                    }}
                                />
                            ) : null}
                            <Button
                                label="Type the code instead"
                                onPress={() => {
                                    setError(null);
                                    setMode("manual");
                                }}
                            />
                        </>
                    )}
                    {error ? (
                        <Text
                            accessibilityRole="alert"
                            style={[styles.error, { color: theme.destructive }]}>
                            {error}
                        </Text>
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
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    screen: { flex: 1 },
    body: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 30 },
    h1: { fontSize: 28, fontWeight: "700", marginBottom: 6 },
    p: { fontSize: TYPE.second, lineHeight: 22, marginBottom: 18 },
    viewfinder: {
        height: 300,
        borderRadius: 24,
        marginBottom: 18,
        overflow: "hidden",
        justifyContent: "flex-end",
    },
    hint: { textAlign: "center", fontSize: TYPE.caption, marginBottom: 16 },
    gap: { marginTop: 8 },
    gapBelow: { marginBottom: 8 },
    error: { marginTop: 14, fontSize: TYPE.second, lineHeight: 21 },
});
