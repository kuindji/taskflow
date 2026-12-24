import { mixColors } from "@taskflow/shared";
import {
    createContext,
    useContext,
    useEffect,
    useEffectEvent,
    useMemo,
    useRef,
    useState,
    type ComponentRef,
    type ReactElement,
    type ReactNode,
} from "react";
import { Keyboard, Pressable, ScrollView, StyleSheet, View, type TextInput } from "react-native";

import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { Field, type FieldProps } from "../ui/Field";
import { CONTROL_HEIGHT } from "../ui/tokens";
import { TYPE } from "../ui/type";

/** To the panel's outer edge, with its outline, and around a form's last row. */
export const REQUEST_SPACE = 14;
export const REQUEST_SIDE = REQUEST_SPACE - 1;
export const REQUEST_FIELD_PADDING = 13;
const REQUEST_RADIUS = 12;
/** About one option: a body never gets smaller, however little room there is. */
const MIN_BODY_HEIGHT = 64;
/** What stays visible above a field that is scrolled to: its label. */
const FIELD_CLEARANCE = 30;

export interface RequestFormHost {
    /** For an open form, footer included. */
    room: number;
    onTyping: (typing: boolean) => void;
}

export const RequestFormContext = createContext<RequestFormHost>({
    room: Infinity,
    onTyping: () => {},
});

type MeasuredView = ComponentRef<typeof View>;

/** For a field that scrolls with the body; null for one in the footer, which is always in view. */
const BodyScrollContext = createContext<((field: MeasuredView | null) => void) | null>(null);

/** The panel's neutral colours: the text colour, more or less of it, over the panel's own fill. */
export function useRequestColors() {
    const theme = useTheme();
    return useMemo(() => {
        const text = theme.requestPanelForeground;
        const tint = (amount: number) => mixColors(text, theme.requestPanel, amount);
        return {
            text,
            muted: theme.cardMutedForeground,
            line: tint(0.08),
            field: tint(0.07),
            fieldFocused: tint(0.28),
            button: tint(0.09),
            pressed: tint(0.05),
            chosen: tint(0.1),
            mark: tint(0.38),
        };
    }, [theme]);
}

/** One request's form: a body that scrolls when room is short, and a last row that is always in view. */
export function RequestForm({
    label,
    error,
    footer,
    children,
}: {
    label: string;
    error?: string | null;
    footer: ReactNode;
    children: ReactNode;
}): ReactElement {
    const theme = useTheme();
    const colors = useRequestColors();
    const { room } = useContext(RequestFormContext);
    const [footerHeight, setFooterHeight] = useState(CONTROL_HEIGHT.md + 2 * REQUEST_SPACE);
    const [bodyHeight, setBodyHeight] = useState(0);
    const maxBodyHeight = Math.max(MIN_BODY_HEIGHT, room - footerHeight);
    const scrolls = bodyHeight > maxBodyHeight;
    const scrollRef = useRef<ComponentRef<typeof ScrollView> | null>(null);
    const bodyRef = useRef<MeasuredView | null>(null);
    const focusedField = useRef<MeasuredView | null>(null);

    const showFocusedField = () => {
        const body = bodyRef.current;
        if (!body) return;
        focusedField.current?.measureLayout(body, (_x, y) =>
            scrollRef.current?.scrollTo({ y: Math.max(0, y - FIELD_CLEARANCE), animated: true }),
        );
    };
    const onKeyboardShown = useEffectEvent(showFocusedField);
    useEffect(() => {
        // The form shrinks along with the keyboard's animation, and its scroll range with it.
        const shown = Keyboard.addListener("keyboardDidShow", () => onKeyboardShown());
        return () => shown.remove();
    }, []);
    const [onFieldFocus] = useState(() => (field: MeasuredView | null) => {
        focusedField.current = field;
        showFocusedField();
    });

    return (
        <View accessibilityLabel={label}>
            <ScrollView
                ref={scrollRef}
                alwaysBounceVertical={false}
                keyboardShouldPersistTaps="handled"
                // Another request took some of the room. The scroll range follows a frame later.
                onLayout={() => requestAnimationFrame(showFocusedField)}
                contentContainerStyle={scrolls && styles.scrolled}
                style={[styles.scroll, { maxHeight: maxBodyHeight }]}>
                <View
                    ref={bodyRef}
                    collapsable={false}
                    onLayout={(event) => setBodyHeight(event.nativeEvent.layout.height)}
                    style={styles.body}>
                    <BodyScrollContext.Provider value={onFieldFocus}>
                        {children}
                    </BodyScrollContext.Provider>
                </View>
            </ScrollView>
            <View
                onLayout={(event) => setFooterHeight(event.nativeEvent.layout.height)}
                style={styles.footer}>
                {scrolls ? <View style={[styles.edge, { backgroundColor: colors.line }]} /> : null}
                {error ? (
                    <AppText
                        accessibilityRole="alert"
                        style={[styles.error, { color: theme.destructive }]}>
                        {error}
                    </AppText>
                ) : null}
                {footer}
            </View>
        </View>
    );
}

/** The buttons of a form's last row, on its right side. */
export function RequestActions({ children }: { children: ReactNode }): ReactElement {
    return <View style={styles.actions}>{children}</View>;
}

export function RequestButton({
    label,
    main = false,
    disabled = false,
    onPress,
}: {
    label: string;
    main?: boolean;
    disabled?: boolean;
    onPress: () => void;
}): ReactElement {
    const theme = useTheme();
    const colors = useRequestColors();
    const accented = main && !disabled;
    return (
        <Pressable
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ disabled }}
            disabled={disabled}
            onPress={onPress}
            style={({ pressed }) => [
                styles.button,
                { backgroundColor: accented ? theme.accent : colors.button },
                pressed && styles.pressed,
            ]}>
            <AppText
                weight="semibold"
                numberOfLines={1}
                style={[
                    styles.buttonLabel,
                    {
                        color: accented
                            ? theme.accentForeground
                            : disabled
                              ? colors.muted
                              : colors.text,
                    },
                ]}>
                {label}
            </AppText>
        </Pressable>
    );
}

export function RequestField({ inputStyle, onFocus, onBlur, ...field }: FieldProps): ReactElement {
    const colors = useRequestColors();
    const { onTyping } = useContext(RequestFormContext);
    const scrollTo = useContext(BodyScrollContext);
    const wrapRef = useRef<MeasuredView | null>(null);
    const [focused, setFocused] = useState(false);
    const setTyping = (typing: boolean) => {
        setFocused(typing);
        onTyping(typing);
        scrollTo?.(typing ? wrapRef.current : null);
    };
    return (
        <View ref={wrapRef} collapsable={false} style={styles.fieldWrap}>
            <Field
                placeholderTextColor={colors.muted}
                {...field}
                onFocus={(event) => {
                    setTyping(true);
                    onFocus?.(event);
                }}
                onBlur={(event) => {
                    setTyping(false);
                    onBlur?.(event);
                }}
                containerStyle={styles.fieldContainer}
                inputStyle={[
                    styles.field,
                    {
                        color: colors.text,
                        backgroundColor: colors.field,
                        borderColor: focused ? colors.fieldFocused : colors.field,
                    },
                    inputStyle,
                ]}
            />
        </View>
    );
}

export type RequestFieldHandle = ComponentRef<typeof TextInput>;

const styles = StyleSheet.create({
    scroll: { flexGrow: 0 },
    scrolled: { paddingBottom: REQUEST_SPACE },
    body: { paddingHorizontal: REQUEST_SIDE },
    footer: { paddingHorizontal: REQUEST_SIDE, paddingVertical: REQUEST_SPACE },
    /** Shows that the body goes on under the last row. */
    edge: { position: "absolute", top: 0, left: 0, right: 0, height: 1 },
    error: { fontSize: TYPE.caption, lineHeight: 18, marginBottom: 10 },
    actions: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 8 },
    button: {
        flexShrink: 0,
        minHeight: CONTROL_HEIGHT.md,
        paddingHorizontal: 16,
        borderRadius: REQUEST_RADIUS,
        alignItems: "center",
        justifyContent: "center",
    },
    buttonLabel: { fontSize: TYPE.second, lineHeight: 20 },
    pressed: { opacity: 0.6 },
    fieldWrap: { flexGrow: 1, flexShrink: 1, minWidth: 0 },
    fieldContainer: { marginBottom: 0 },
    field: {
        paddingHorizontal: REQUEST_FIELD_PADDING - 1,
        paddingVertical: 0,
        borderWidth: 1,
        borderRadius: REQUEST_RADIUS,
        fontSize: TYPE.second,
    },
});
