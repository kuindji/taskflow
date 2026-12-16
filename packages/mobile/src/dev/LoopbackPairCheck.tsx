import {
    exchangeMobilePairCode,
    MobileClient,
    parsePairingLink,
    type MobileConnectionStatus,
} from "@taskflow/mobile-core";
import { MSG, type SystemInfo } from "@taskflow/shared";
import { useState, type ReactElement } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import { createNativeWebSocket } from "../native/websocket";
import { useTheme } from "../theme/useTheme";

const CONNECT_DEADLINE_MS = 15_000;

function waitForConnected(client: MobileClient): Promise<void> {
    return new Promise((resolve, reject) => {
        let unsubscribe: (() => void) | null = null;
        const timer = setTimeout(() => {
            finish();
            reject(new Error(`not connected after ${CONNECT_DEADLINE_MS / 1000} s`));
        }, CONNECT_DEADLINE_MS);
        const finish = () => {
            clearTimeout(timer);
            unsubscribe?.();
        };
        const settle = (status: MobileConnectionStatus) => {
            if (status === "connected") {
                finish();
                resolve();
            } else if (status === "unauthorized") {
                finish();
                reject(new Error("unauthorized"));
            }
        };
        unsubscribe = client.onStatusChange(settle);
        settle(client.getStatus());
    });
}

/** Dev-only: pairs with a `taskflow://pair` link from scripts/dev-pair.ts and asks for SYSTEM_INFO. */
export function LoopbackPairCheck(): ReactElement {
    const theme = useTheme();
    const [link, setLink] = useState("");
    const [result, setResult] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    // One check at a time: a stalled earlier check would otherwise overwrite a later result.
    const run = async () => {
        if (busy) return;
        setBusy(true);
        try {
            await check();
        } finally {
            setBusy(false);
        }
    };

    const check = async () => {
        setResult("pairing…");
        const target = parsePairingLink(link, { allowLoopbackHttp: true });
        if (!target) {
            setResult("not a taskflow://pair link");
            return;
        }
        // A backend that accepts the POST and stalls would otherwise hold the gate on "pairing…".
        const abort = new AbortController();
        const deadline = setTimeout(() => abort.abort(), CONNECT_DEADLINE_MS);
        const pair = await exchangeMobilePairCode(target.origin, target.code, "Gate", (url, init) =>
            fetch(url, { ...init, signal: abort.signal }),
        ).finally(() => clearTimeout(deadline));
        if (!pair.ok) {
            setResult(`pairing failed: ${pair.error}`);
            return;
        }
        const client = new MobileClient({
            target: { origin: target.origin, token: pair.token },
            createWebSocket: createNativeWebSocket,
            fetch,
        });
        try {
            client.connect();
            await waitForConnected(client);
            const info = await client.sendRequest<SystemInfo>(MSG.SYSTEM_INFO, {});
            setResult(`SYSTEM_INFO from ${info.hostname}: ${JSON.stringify(info.mobileProtocol)}`);
        } catch (error) {
            setResult(`failed: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
            client.close();
        }
    };

    return (
        <View style={[styles.box, { backgroundColor: theme.card, borderColor: theme.hairline }]}>
            <Text style={{ color: theme.cardForeground }}>Pair over loopback</Text>
            <TextInput
                accessibilityLabel="Pairing link"
                autoCapitalize="none"
                autoCorrect={false}
                placeholder="taskflow://pair?host=…&code=…"
                placeholderTextColor={theme.mutedForeground}
                value={link}
                onChangeText={setLink}
                returnKeyType="go"
                onSubmitEditing={() => void run()}
                style={[styles.input, { color: theme.foreground, borderColor: theme.border }]}
            />
            <Pressable
                accessibilityRole="button"
                disabled={busy}
                onPress={() => void run()}
                style={[styles.button, { backgroundColor: theme.secondary }]}>
                <Text style={{ color: theme.secondaryForeground }}>Pair and send SYSTEM_INFO</Text>
            </Pressable>
            {result !== null ? (
                <Text selectable style={{ color: theme.mutedForeground }}>
                    {result}
                </Text>
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create({
    box: { padding: 12, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, gap: 8 },
    input: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, padding: 8, fontSize: 16 },
    button: { padding: 10, borderRadius: 8, alignItems: "center" },
});
