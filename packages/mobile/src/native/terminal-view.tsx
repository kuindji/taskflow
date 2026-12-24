// Adapted from pingdotgg/t3code@9b5a8d8c6ef00f06512358235f32dc091738a057,
// apps/mobile/src/features/terminal/NativeTerminalSurface.tsx and nativeTerminalModule.ts.
// Copyright (c) 2026 T3 Tools Inc. MIT License; see THIRD_PARTY_LICENSES.md.
import type { TerminalGrid } from "@taskflow/shared";
import { requireNativeView } from "expo";
import {
    useEffect,
    useImperativeHandle,
    useRef,
    useState,
    type ReactElement,
    type Ref,
} from "react";
import type { NativeSyntheticEvent, StyleProp, ViewProps, ViewStyle } from "react-native";

import { FONT_CODE } from "../theme/fonts";

/** Colours as `#rrggbb`. */
export interface TerminalViewTheme {
    background: string;
    foreground: string;
    cursor: string;
    /** The 16 ANSI colours, in order. */
    palette: readonly string[];
}

export interface TerminalViewHandle {
    /** `reset` replaces the screen. Settles once the data is parsed. */
    writeOutput(data: string, reset: boolean): Promise<void>;
    /** The terminal's real size. Takes its place between writes. */
    setGrid(grid: TerminalGrid): Promise<void>;
    resetInput(): Promise<void>;
    dismissKeyboard(): Promise<void>;
    /** DEC mode 2004, read when a paste happens. */
    isBracketedPaste(): Promise<boolean>;
}

interface TerminalViewProps {
    ref?: Ref<TerminalViewHandle>;
    terminalKey: string;
    fontSize: number;
    theme: TerminalViewTheme;
    readOnly: boolean;
    /** Changing it raises the keyboard. */
    focusRequest: number;
    /** Typing and mouse reports. Never answers to queries: the backend gives those. */
    onInput(data: string): void;
    onPaste(text: string): void;
    /** What fits on this device, whatever the grid is. */
    onSize(grid: TerminalGrid): void;
    /** Whether a hardware keyboard is connected: once at first, then on every change. */
    onHardwareKeyboard?(connected: boolean): void;
    style?: StyleProp<ViewStyle>;
}

interface NativeTerminalHandle {
    writeOutput(data: string, reset: boolean): Promise<void>;
    setGrid(cols: number, rows: number): Promise<void>;
    resetInput(): Promise<void>;
    dismissKeyboard(): Promise<void>;
    isBracketedPaste(): Promise<boolean>;
}

interface NativeTerminalProps
    extends
        ViewProps,
        Omit<
            TerminalViewProps,
            "ref" | "onInput" | "onPaste" | "onSize" | "onHardwareKeyboard" | "style"
        > {
    ref: Ref<NativeTerminalHandle>;
    fontFamily: string;
    onReady: () => void;
    onInput: (event: NativeSyntheticEvent<{ data: string }>) => void;
    onPaste: (event: NativeSyntheticEvent<{ text: string }>) => void;
    onSize: (event: NativeSyntheticEvent<TerminalGrid>) => void;
    onHardwareKeyboard: (event: NativeSyntheticEvent<{ connected: boolean }>) => void;
}

const NativeView = requireNativeView<NativeTerminalProps>("TaskflowTerminal");

interface MountGate {
    mounted: Promise<void>;
    open: () => void;
}

function createMountGate(): MountGate {
    let open = () => {};
    const mounted = new Promise<void>((resolve) => {
        open = resolve;
    });
    return { mounted, open };
}

function TerminalSurface(props: TerminalViewProps): ReactElement {
    const { ref, onInput, onPaste, onSize, onHardwareKeyboard, ...rest } = props;
    const native = useRef<NativeTerminalHandle>(null);
    // Expo retries a call to a view that isn't registered yet, which would let later calls
    // overtake it. So calls wait here for the view to be mounted, in order.
    const [gate] = useState(createMountGate);

    // After an unmount the waiting calls run into the missing view and reject.
    useEffect(() => gate.open, [gate]);

    useImperativeHandle(ref, () => {
        const call = async <T,>(run: (view: NativeTerminalHandle) => Promise<T>): Promise<T> => {
            await gate.mounted;
            if (!native.current) throw new Error("The terminal view is gone");
            return run(native.current);
        };
        return {
            writeOutput: (data, reset) => call((view) => view.writeOutput(data, reset)),
            setGrid: ({ cols, rows }) => call((view) => view.setGrid(cols, rows)),
            resetInput: () => call((view) => view.resetInput()),
            dismissKeyboard: () => call((view) => view.dismissKeyboard()),
            isBracketedPaste: () => call((view) => view.isBracketedPaste()),
        };
    }, [gate]);

    return (
        <NativeView
            {...rest}
            ref={native}
            fontFamily={FONT_CODE}
            onReady={gate.open}
            onInput={({ nativeEvent }) => onInput(nativeEvent.data)}
            onPaste={({ nativeEvent }) => onPaste(nativeEvent.text)}
            onSize={({ nativeEvent }) => onSize({ cols: nativeEvent.cols, rows: nativeEvent.rows })}
            onHardwareKeyboard={({ nativeEvent }) => onHardwareKeyboard?.(nativeEvent.connected)}
        />
    );
}

/** A terminal drawn by libghostty-vt. It starts empty: write a snapshot, then the output. */
export function TerminalView(props: TerminalViewProps): ReactElement {
    // Another terminal is another view, so nothing of the previous one can reach it.
    return <TerminalSurface key={props.terminalKey} {...props} />;
}
