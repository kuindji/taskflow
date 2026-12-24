import { ConnectionLostError, type MobileSessionOwner } from "@taskflow/mobile-core";
import type { SdkTransport } from "@taskflow/session-ui/core";
import {
    MSG,
    type SessionHistoryPayload,
    type SessionHistoryResponse,
    type SessionRef,
    type SessionResumePayload,
    type TerminalGrid,
} from "@taskflow/shared";
import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { StyleSheet, View } from "react-native";

import { useConnection } from "../connection/useConnection";
import { useSocketUp } from "../connection/useSocketUp";
import { errorMessage } from "../lib/composer-state";
import { isReady } from "../lib/usage-limits-load";
import { TerminalView, type TerminalViewHandle } from "../native/terminal-view";
import { Banner } from "../session/Banner";
import { StartingView } from "../session/StartingView";
import { TranscriptBar } from "../session/TranscriptView";
import { useTheme } from "../theme/useTheme";
import { HEADER_FADE_TAIL } from "../ui/Chrome";
import { terminalViewTheme } from "./terminal-view-theme";
import { TerminalGate } from "./TerminalGate";
import { useSettledSize } from "./use-settled-size";

interface SavedTerminalProps {
    session: SessionRef;
    owner: MobileSessionOwner;
    transport: SdkTransport;
    /** Measured height of the floating header, and whether it is measured yet. */
    topInset: number;
    topInsetReady: boolean;
    resuming: boolean;
    /** Why the last resume or close failed. */
    error: string | null;
    /** With the size and colours this device will draw it with. */
    onResume: (launch: Omit<SessionResumePayload, "sessionId">) => void;
    onClose: () => void;
}

/** An interrupted terminal: its saved output to read, with Resume and Close. */
export function SavedTerminal(props: SavedTerminalProps): ReactElement {
    return (
        <TerminalGate topInset={props.topInset} topInsetReady={props.topInsetReady}>
            {(fontSize) => <SavedOutput {...props} fontSize={fontSize} />}
        </TerminalGate>
    );
}

function SavedOutput(props: SavedTerminalProps & { fontSize: number }): ReactElement {
    const { session, owner, transport } = props;
    const theme = useTheme();
    const { readyEpoch } = useConnection();
    /** 0 while nothing can be asked for. */
    const epoch = isReady({ readyEpoch, socketUp: useSocketUp() }) ? readyEpoch : 0;
    const view = useRef<TerminalViewHandle>(null);
    const [size, reportSize] = useSettledSize();
    const [attempt, setAttempt] = useState(0);
    const [loadError, setLoadError] = useState<string | null>(null);
    /** The size of the output on screen. */
    const [shownSize, setShownSize] = useState<TerminalGrid | null>(null);
    const colors = theme.terminal;
    const viewTheme = useMemo(() => terminalViewTheme(colors), [colors]);
    const taskId = "taskId" in owner ? owner.taskId : undefined;
    const projectId = "projectId" in owner ? owner.projectId : undefined;
    const master = "master" in owner ? true : undefined;

    const isShown = size !== null && shownSize === size;
    useEffect(() => {
        if (!size || isShown || epoch === 0) return undefined;
        let isCurrent = true;
        const load = async (): Promise<void> => {
            const payload: SessionHistoryPayload = {
                sessionId: session.id,
                taskId,
                projectId,
                master,
                fit: size,
            };
            try {
                const { data } = await transport.sendRequest<SessionHistoryResponse>(
                    MSG.SESSION_HISTORY,
                    payload,
                );
                const terminal = view.current;
                if (!isCurrent || !terminal) return;
                // The view keeps the order of its calls.
                await Promise.all([terminal.setGrid(size), terminal.writeOutput(data, true)]);
                if (isCurrent) setShownSize(size);
            } catch (error) {
                // The next connection asks again.
                if (!isCurrent || error instanceof ConnectionLostError) return;
                setLoadError(errorMessage(error));
            }
        };
        setLoadError(null);
        void load();
        return () => {
            isCurrent = false;
        };
    }, [transport, session.id, taskId, projectId, master, size, isShown, epoch, attempt]);

    return (
        <View style={styles.fill}>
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
                    terminalKey={session.id}
                    fontSize={props.fontSize}
                    theme={viewTheme}
                    readOnly
                    focusRequest={0}
                    onInput={ignore}
                    onPaste={ignore}
                    onSize={reportSize}
                    style={styles.terminal}
                />
                {shownSize === null && loadError === null ? (
                    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
                        <StartingView text="Loading…" topInset={props.topInset} />
                    </View>
                ) : null}
                {loadError !== null ? (
                    <View
                        pointerEvents="box-none"
                        style={[styles.notice, { top: props.topInset + HEADER_FADE_TAIL }]}>
                        <Banner
                            tone="error"
                            text={loadError}
                            onRetry={() => setAttempt((current) => current + 1)}
                        />
                    </View>
                ) : null}
            </View>
            <TranscriptBar
                label={session.label}
                resumeAvailable={Boolean(session.nativeSessionId)}
                reason={session.restoreError}
                resuming={props.resuming}
                error={props.error}
                onResume={() => props.onResume({ ...size, terminalColors: colors })}
                onClose={props.onClose}
            />
        </View>
    );
}

/** It is read-only: nothing the view reports goes anywhere. */
function ignore(): void {}

const styles = StyleSheet.create({
    fill: { flex: 1 },
    terminal: { flex: 1, marginHorizontal: 4 },
    notice: { position: "absolute", left: 0, right: 0 },
});
