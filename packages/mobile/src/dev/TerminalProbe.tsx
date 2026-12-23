import type { TerminalGrid } from "@taskflow/shared";
import { useMemo, useRef, useState, type ReactElement } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import {
    TerminalView,
    type TerminalViewHandle,
    type TerminalViewTheme,
} from "../native/terminal-view";
import { FONT_CODE } from "../theme/fonts";
import { useTheme } from "../theme/useTheme";
import fixtures from "./terminal-fixtures.json";

type FixtureName = keyof typeof fixtures;

const FIXTURE_NAMES = Object.keys(fixtures) as FixtureName[];
const STREAM_BYTES = 5 * 1024 * 1024;
const CHUNK_BYTES = 16 * 1024;
const BIG_SCREEN_BYTES = 1024 * 1024;
const DROPPED_FRAME_GAP_MS = 20;
const COLLAPSED_MS = 1000;
const LOG_LINES = 4;

/** Coloured log lines, `bytes` long. */
function logOutput(bytes: number): string {
    const lines: string[] = [];
    let length = 0;
    for (let i = 1; length < bytes; i += 1) {
        const line = `\x1b[3${1 + (i % 6)}m${String(i).padStart(6)}\x1b[0m GET /api/items/${i} \x1b[1m200\x1b[0m in ${i % 97} ms\r\n`;
        lines.push(line);
        length += line.length;
    }
    return lines.join("");
}

/** Counts the frames that came late until `stop`. */
function countFrames(): { stop: () => { dropped: number; longest: number } } {
    let dropped = 0;
    let longest = 0;
    let last = performance.now();
    let frame = requestAnimationFrame(function count(now) {
        longest = Math.max(longest, now - last);
        if (now - last > DROPPED_FRAME_GAP_MS) dropped += 1;
        last = now;
        frame = requestAnimationFrame(count);
    });
    return {
        stop: () => {
            cancelAnimationFrame(frame);
            return { dropped, longest: Math.round(longest) };
        },
    };
}

function ProbeButton(props: { label: string; onPress: () => void }): ReactElement {
    const theme = useTheme();
    return (
        <Pressable
            accessibilityRole="button"
            onPress={props.onPress}
            style={[styles.button, { backgroundColor: theme.secondary }]}>
            <Text style={[styles.label, { color: theme.secondaryForeground }]}>{props.label}</Text>
        </Pressable>
    );
}

/** Replays recorded terminals in the native view, and shows everything the view reports. */
export function TerminalProbe(): ReactElement {
    const theme = useTheme();
    const terminal = useRef<TerminalViewHandle>(null);
    const [run, setRun] = useState(0);
    const [collapsed, setCollapsed] = useState(false);
    const [readOnly, setReadOnly] = useState(false);
    const [focusRequest, setFocusRequest] = useState(0);
    const [log, setLog] = useState<string[]>([]);
    const [fixture, setFixture] = useState<FixtureName>("shell");

    const colors = useMemo<TerminalViewTheme>(
        () => ({
            background: theme.background,
            foreground: theme.foreground,
            cursor: theme.foreground,
            palette: [
                theme.ansi.black,
                theme.ansi.red,
                theme.ansi.green,
                theme.ansi.yellow,
                theme.ansi.blue,
                theme.ansi.magenta,
                theme.ansi.cyan,
                theme.ansi.white,
                theme.ansi.brightBlack,
                theme.ansi.brightRed,
                theme.ansi.brightGreen,
                theme.ansi.brightYellow,
                theme.ansi.brightBlue,
                theme.ansi.brightMagenta,
                theme.ansi.brightCyan,
                theme.ansi.brightWhite,
            ],
        }),
        [theme],
    );

    const note = (line: string): void => {
        setLog((current) => [line, ...current].slice(0, LOG_LINES));
    };
    /** Runs an action against the view and shows how it ended. */
    const act = (name: string, action: (view: TerminalViewHandle) => Promise<string>): void => {
        const view = terminal.current;
        if (!view) return;
        action(view).then(
            (result) => note(`${name}: ${result}`),
            (error: unknown) => note(`${name} failed: ${String(error)}`),
        );
    };

    const show = (name: FixtureName): void => {
        setFixture(name);
        act(name, async (view) => {
            await view.setGrid(fixtures[name].grid);
            await view.writeOutput(fixtures[name].snapshot, true);
            return "snapshot";
        });
    };
    const live = (): void => {
        act(fixture, async (view) => {
            await view.writeOutput(fixtures[fixture].live, false);
            return "live output";
        });
    };
    const stream = (): void => {
        act("stream", async (view) => {
            const output = logOutput(STREAM_BYTES);
            const frames = countFrames();
            const start = performance.now();
            for (let at = 0; at < output.length; at += CHUNK_BYTES) {
                await view.writeOutput(output.slice(at, at + CHUNK_BYTES), false);
            }
            const seconds = ((performance.now() - start) / 1000).toFixed(1);
            const { dropped, longest } = frames.stop();
            return `${seconds} s, ${dropped} dropped frames, longest ${longest} ms`;
        });
    };
    /** A fresh view without a size: everything has to wait in it, whole and in order. */
    const order = (): void => {
        setCollapsed(true);
        setRun((current) => current + 1);
        setTimeout(() => setCollapsed(false), COLLAPSED_MS);
        // The next tick has the new view.
        setTimeout(() => {
            act("order", async (view) => {
                // CSI 999 C goes to the last column, so each "<" marks the width it was printed at.
                await Promise.all([
                    view.setGrid({ cols: 40, rows: 30 }),
                    view.writeOutput(
                        `${logOutput(BIG_SCREEN_BYTES)}end of the big screen\x1b[999C<\r\n`,
                        true,
                    ),
                    view.setGrid({ cols: 54, rows: 30 }),
                    view.writeOutput("the added line\x1b[999C<\r\n", false),
                ]);
                return "all settled";
            });
        }, 100);
    };
    const paste = (): void => {
        act("bracketed paste", async (view) => String(await view.isBracketedPaste()));
    };

    return (
        <SafeAreaView style={[styles.screen, { backgroundColor: theme.background }]}>
            <View style={styles.toolbar}>
                {FIXTURE_NAMES.map((name) => (
                    <ProbeButton key={name} label={name} onPress={() => show(name)} />
                ))}
                <ProbeButton label="Live" onPress={live} />
                <ProbeButton label="Stream" onPress={stream} />
                <ProbeButton label="Order" onPress={order} />
                <ProbeButton label="2004?" onPress={paste} />
                <ProbeButton
                    label="Focus"
                    onPress={() => setFocusRequest((current) => current + 1)}
                />
                <ProbeButton
                    label={readOnly ? "Unlock" : "Lock"}
                    onPress={() => setReadOnly((current) => !current)}
                />
            </View>
            <Text
                numberOfLines={LOG_LINES}
                style={[styles.log, { color: theme.mutedForeground }]}
                testID="terminal-probe-log">
                {log.join("\n")}
            </Text>
            <TerminalView
                ref={terminal}
                terminalKey={`probe-${run}`}
                fontSize={12}
                theme={colors}
                readOnly={readOnly}
                focusRequest={focusRequest}
                onInput={(data) => note(`input ${JSON.stringify(data)}`)}
                onPaste={(text) => note(`paste ${JSON.stringify(text)}`)}
                onSize={({ cols, rows }: TerminalGrid) => note(`size ${cols}x${rows}`)}
                style={collapsed ? styles.collapsed : styles.terminal}
            />
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    screen: { flex: 1 },
    toolbar: { flexDirection: "row", flexWrap: "wrap", gap: 6, padding: 6 },
    button: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6 },
    label: { fontSize: 12 },
    log: { fontFamily: FONT_CODE, fontSize: 10, lineHeight: 13, height: 13 * LOG_LINES },
    terminal: { flex: 1 },
    collapsed: { height: 0 },
});
