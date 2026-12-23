import { useIsFocused } from "@react-navigation/native";
import type { SdkTransport } from "@taskflow/session-ui/core";
import type { TerminalGrid } from "@taskflow/shared";
import * as Clipboard from "expo-clipboard";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useConnection } from "../connection/useConnection";
import { useSocketUp } from "../connection/useSocketUp";
import {
    applyModifier,
    isPasteChord,
    type TerminalKey,
    type TerminalModifier,
} from "../lib/terminal-input";
import { isReady } from "../lib/usage-limits-load";
import { TerminalView, type TerminalViewHandle } from "../native/terminal-view";
import { useKeyboardVisible } from "../native/use-keyboard-visible";
import { Banner } from "../session/Banner";
import { KeyboardAvoider } from "../session/KeyboardAvoider";
import { StartingView } from "../session/StartingView";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { HEADER_FADE_TAIL } from "../ui/Chrome";
import { TYPE } from "../ui/type";
import {
    createTerminalController,
    type TerminalController,
    type TerminalStatus,
} from "./terminal-controller";
import { useTerminalFontSize } from "./terminal-font-size-store";
import { terminalViewTheme } from "./terminal-view-theme";
import { TerminalKeyBar } from "./TerminalKeyBar";
import { useTerminalShown } from "./use-terminal-shown";

/** Longer than a frame of the keyboard's animation, which reports a size for every row it passes. */
const SIZE_SETTLE_MS = 150;
/** An arrow key. Anything longer is a mouse report or several steps of a scroll. */
const ARROW_LENGTH = 3;

interface TerminalScreenProps {
    sessionId: string;
    transport: SdkTransport;
    /** A sheet covers the session. */
    obscured: boolean;
    /** Measured height of the floating header, and whether it is measured yet. */
    topInset: number;
    topInsetReady: boolean;
}

/** The first size at once, then only sizes that last. */
function useSettledSize(): [TerminalGrid | null, (size: TerminalGrid) => void] {
    const [size, setSize] = useState<TerminalGrid | null>(null);
    const hasSize = useRef(false);
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    useEffect(() => () => clearTimeout(timer.current), []);
    const report = useCallback((next: TerminalGrid) => {
        clearTimeout(timer.current);
        if (hasSize.current) {
            timer.current = setTimeout(() => setSize(next), SIZE_SETTLE_MS);
            return;
        }
        hasSize.current = true;
        setSize(next);
    }, []);
    return [size, report];
}

/** A terminal session, live: its screen, a key bar and the keyboard. */
export function TerminalScreen(props: TerminalScreenProps): ReactElement {
    const theme = useTheme();
    const { terminalsSupported } = useConnection();
    const fontSize = useTerminalFontSize();
    if (!terminalsSupported) {
        return (
            <View style={[styles.message, { paddingTop: props.topInset }]}>
                <AppText style={[styles.messageText, { color: theme.mutedForeground }]}>
                    Update Taskflow on this machine to open terminals here.
                </AppText>
            </View>
        );
    }
    // Measured any earlier, the terminal would get a size it doesn't keep.
    if (fontSize === null || !props.topInsetReady) return <View style={styles.fill} />;
    return <LiveTerminal {...props} fontSize={fontSize} />;
}

function LiveTerminal(props: TerminalScreenProps & { fontSize: number }): ReactElement {
    const { sessionId, transport } = props;
    const theme = useTheme();
    const insets = useSafeAreaInsets();
    const { readyEpoch, platform } = useConnection();
    const isConnected = isReady({ readyEpoch, socketUp: useSocketUp() });
    const isVisible = useIsFocused() && !props.obscured;
    const isKeyboardUp = useKeyboardVisible();

    const view = useRef<TerminalViewHandle>(null);
    const [controller, setController] = useState<TerminalController | null>(null);
    const [state, setState] = useState<{ status: TerminalStatus; error?: string }>({
        status: "loading",
    });
    const [hasScreen, setHasScreen] = useState(false);
    const [size, reportSize] = useSettledSize();
    const [modifier, setModifier] = useState<TerminalModifier | null>(null);
    const [focusRequest, setFocusRequest] = useState(0);
    const [hasHardwareKeyboard, setHasHardwareKeyboard] = useState(false);
    const colors = theme.terminal;
    const latestColors = useRef(colors);
    useEffect(() => {
        latestColors.current = colors;
    }, [colors]);
    const viewTheme = useMemo(() => terminalViewTheme(colors), [colors]);

    useEffect(() => {
        const handle = view.current;
        if (!handle) return undefined;
        const next = createTerminalController({
            sessionId,
            transport,
            colors: latestColors.current,
            view: handle,
            onStatus: (status, error) => {
                setState({ status, error });
                if (status === "live") setHasScreen(true);
            },
        });
        setController(next);
        return () => {
            next.dispose();
            setController(null);
        };
    }, [sessionId, transport]);

    useEffect(() => controller?.setColors(colors), [controller, colors]);
    useEffect(() => {
        if (size) controller?.setSize(size);
    }, [controller, size]);
    useEffect(
        () => controller?.setConnection(isConnected ? readyEpoch : 0),
        [controller, isConnected, readyEpoch],
    );
    useTerminalShown(controller, isVisible);

    useEffect(() => {
        if (!isVisible) view.current?.dismissKeyboard().catch(() => undefined);
    }, [isVisible]);

    const pasteClipboard = (): void => controller?.paste(Clipboard.getStringAsync());
    const type = (data: string): void => {
        if (!modifier || (data.startsWith("\x1b") && data.length > ARROW_LENGTH)) {
            controller?.input(data);
            return;
        }
        setModifier(null);
        if (isPasteChord(data, modifier, platform)) pasteClipboard();
        else controller?.input(applyModifier(data, modifier));
    };
    const pressKey = (key: TerminalKey): void => {
        if (key.data === undefined) {
            setModifier((current) => (current === key.modifier ? null : (key.modifier ?? null)));
            return;
        }
        // The key goes past the text field, so a syllable it holds must not be composed further.
        view.current?.resetInput().catch(() => undefined);
        type(key.data);
    };
    const pressPaste = (): void => {
        view.current?.resetInput().catch(() => undefined);
        setModifier(null);
        pasteClipboard();
    };
    const pressKeyboard = (): void => {
        if (isKeyboardUp) view.current?.dismissKeyboard().catch(() => undefined);
        else setFocusRequest((current) => current + 1);
    };

    const { status } = state;
    const isOver = status === "ended" || status === "failed";
    return (
        <KeyboardAvoider>
            <View
                style={[
                    styles.fill,
                    {
                        backgroundColor: colors.background,
                        paddingTop: props.topInset + HEADER_FADE_TAIL,
                    },
                ]}>
                <TerminalView
                    ref={view}
                    terminalKey={sessionId}
                    fontSize={props.fontSize}
                    theme={viewTheme}
                    readOnly={isOver}
                    focusRequest={focusRequest}
                    onInput={type}
                    onPaste={(text) => controller?.paste(text)}
                    onSize={reportSize}
                    onHardwareKeyboard={setHasHardwareKeyboard}
                    style={styles.terminal}
                />
                {status === "loading" && !hasScreen ? (
                    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
                        <StartingView text="Loading…" topInset={props.topInset} />
                    </View>
                ) : null}
                {status === "reconnecting" || status === "failed" ? (
                    <View
                        pointerEvents="box-none"
                        style={[styles.notice, { top: props.topInset + HEADER_FADE_TAIL }]}>
                        {status === "failed" ? (
                            <Banner
                                tone="error"
                                text={state.error ?? "This terminal couldn't be loaded."}
                                onRetry={() => controller?.retry()}
                            />
                        ) : (
                            <Banner tone="info" text="Reconnecting…" />
                        )}
                    </View>
                ) : null}
            </View>
            {status === "ended" ? null : (
                <TerminalKeyBar
                    platform={platform}
                    modifier={modifier}
                    disabled={status !== "live"}
                    keyboard={hasHardwareKeyboard ? "hardware" : isKeyboardUp ? "shown" : "hidden"}
                    bottomInset={isKeyboardUp ? 0 : insets.bottom}
                    onKey={pressKey}
                    onPaste={pressPaste}
                    onKeyboard={pressKeyboard}
                />
            )}
        </KeyboardAvoider>
    );
}

const styles = StyleSheet.create({
    fill: { flex: 1 },
    terminal: { flex: 1, marginHorizontal: 4 },
    notice: { position: "absolute", left: 0, right: 0 },
    message: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
    messageText: { fontSize: TYPE.second, lineHeight: 22, textAlign: "center" },
});
