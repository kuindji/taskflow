import {
    useCallback,
    useContext,
    useEffect,
    useId,
    useMemo,
    useRef,
    useState,
    type ReactElement,
    type ReactNode,
} from "react";
import {
    AccessibilityInfo,
    Keyboard,
    Pressable,
    ScrollView,
    StyleSheet,
    View,
    type LayoutChangeEvent,
    type StyleProp,
    type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as Haptics from "expo-haptics";

import {
    computeDropdownPlacement,
    DROPDOWN_OUTER_PADDING,
    DROPDOWN_ROW_GAP,
    DROPDOWN_ROW_HEIGHT,
    toHostRelativeRect,
    type DropdownPlacement,
    type DropdownRect,
    type DropdownSafeInsets,
    type DropdownSize,
} from "../lib/dropdown-placement";
import { useTheme } from "../theme/useTheme";
import { AppText } from "./AppText";
import {
    DropdownHostContext,
    useDropdownHost,
    type DropdownOption,
    type DropdownViewRef,
    type OpenDropdownRequest,
} from "./dropdown-context";
import { resolveGlassFallback, useGlassState } from "./glass-surface-model";
import { GlassSurface } from "./GlassSurface";
import { PenIcon } from "./PenIcon";
import { CONTROL_HEIGHT, RADIUS } from "./tokens";
import { TYPE } from "./type";

const KEYBOARD_SETTLE_FALLBACK_MS = 350;

interface ActiveDropdown {
    readonly request: OpenDropdownRequest;
    readonly anchor: DropdownRect;
    readonly hostSize: DropdownSize;
    readonly placement: DropdownPlacement;
}

function countDividers(options: readonly DropdownOption[]): number {
    return options.reduce(
        (sum, option, index) => sum + (index > 0 && option.dividerBefore ? 1 : 0),
        0,
    );
}

function placementForRequest(
    request: OpenDropdownRequest,
    anchor: DropdownRect,
    hostSize: DropdownSize,
    safeInsets: Partial<DropdownSafeInsets>,
): DropdownPlacement | null {
    return computeDropdownPlacement({
        anchor,
        hostSize,
        safeInsets,
        itemCount: request.options.length,
        dividerCount: countDividers(request.options),
        maxHeight: request.maxHeight,
        minWidth: request.minWidth,
        maxWidth: request.maxWidth,
        align: request.align,
    });
}

interface PendingOpen {
    readonly token: number;
    readonly request: OpenDropdownRequest;
    timer: ReturnType<typeof setTimeout> | null;
    frameId: number | null;
}

function measureViewInWindow(view: DropdownViewRef | null): Promise<DropdownRect | null> {
    if (!view || typeof view.measureInWindow !== "function") {
        return Promise.resolve(null);
    }
    return new Promise((resolve) => {
        try {
            view.measureInWindow((x, y, width, height) => {
                resolve({ x, y, width, height });
            });
        } catch {
            resolve(null);
        }
    });
}

function focusAccessibilityNode(target: DropdownViewRef | null): void {
    if (!target) return;
    if (typeof AccessibilityInfo?.sendAccessibilityEvent !== "function") {
        return;
    }
    try {
        AccessibilityInfo.sendAccessibilityEvent(target, "focus");
    } catch {
        // Non-native test environments may omit host accessibility handlers.
    }
}

function codeWellColumnWidth(options: readonly DropdownOption[]): number {
    let longest = 0;
    for (const option of options) {
        if (option.codeWell && option.codeWell.length > longest) {
            longest = option.codeWell.length;
        }
    }
    if (longest === 0) return 0;
    return Math.min(68, Math.max(36, longest * 8 + 14));
}

export interface DropdownHostProps {
    /** Optional safe-area inset override inside the host (defaults to `useSafeAreaInsets()`). */
    safeInsets?: Partial<DropdownSafeInsets>;
    style?: StyleProp<ViewStyle>;
    children: ReactNode;
}

/**
 * Sheet- or screen-scoped host for TaskTray custom frosted dropdowns.
 * Render inside the sheet/screen root `View` (outside any `ScrollView`) so
 * dropdown popovers render as siblings above the content — never via nested `<Modal>`.
 */
export function DropdownHost({ safeInsets, style, children }: DropdownHostProps): ReactElement {
    const theme = useTheme();
    const { reduceTransparency } = useGlassState();
    const popoverPalette = resolveGlassFallback(theme, reduceTransparency, "dropdown");
    const contextInsets = useSafeAreaInsets();
    const resolvedInsets = safeInsets ?? contextInsets;
    const hostRef = useRef<DropdownViewRef | null>(null);
    const hostSizeRef = useRef<DropdownSize>({ width: 0, height: 0 });
    const keyboardVisibleRef = useRef(false);
    const pendingRef = useRef<PendingOpen | null>(null);
    const inFlightRef = useRef<{ id: string; request: OpenDropdownRequest } | null>(null);
    const activeRef = useRef<ActiveDropdown | null>(null);
    const initialOptionRef = useRef<DropdownViewRef | null>(null);
    const pendingFocusRestoreRef = useRef<DropdownViewRef | null>(null);
    const tokenRef = useRef(0);
    const mountedRef = useRef(true);
    const insetsRef = useRef<Partial<DropdownSafeInsets>>(resolvedInsets);

    const [active, setActive] = useState<ActiveDropdown | null>(null);

    useEffect(() => {
        insetsRef.current = resolvedInsets;
    }, [resolvedInsets]);

    const cancelPending = useCallback(() => {
        const pending = pendingRef.current;
        if (pending) {
            if (pending.timer !== null) {
                clearTimeout(pending.timer);
                pending.timer = null;
            }
            if (pending.frameId !== null && typeof cancelAnimationFrame === "function") {
                cancelAnimationFrame(pending.frameId);
                pending.frameId = null;
            }
            pendingRef.current = null;
        }
    }, []);

    const dismiss = useCallback(
        (options?: { restoreFocus?: boolean }) => {
            const previousFocusTarget = activeRef.current?.request.focusRef.current ?? null;
            tokenRef.current += 1;
            inFlightRef.current = null;
            cancelPending();
            activeRef.current = null;
            if (options?.restoreFocus && previousFocusTarget) {
                pendingFocusRestoreRef.current = previousFocusTarget;
            }
            setActive(null);
        },
        [cancelPending],
    );

    const mountDropdown = useCallback(async (request: OpenDropdownRequest, token: number) => {
        if (!mountedRef.current || tokenRef.current !== token) return;
        inFlightRef.current = { id: request.id, request };
        const [triggerRect, hostRect] = await Promise.all([
            measureViewInWindow(request.anchorRef.current),
            measureViewInWindow(hostRef.current),
        ]);
        if (!mountedRef.current || tokenRef.current !== token) return;
        const latestRequest =
            inFlightRef.current?.id === request.id ? inFlightRef.current.request : request;
        inFlightRef.current = null;
        if (!triggerRect || !hostRect || latestRequest.options.length === 0) return;

        const anchor = toHostRelativeRect(triggerRect, hostRect);
        if (!anchor) return;

        const hostSize: DropdownSize = {
            width: hostSizeRef.current.width > 0 ? hostSizeRef.current.width : hostRect.width,
            height: hostSizeRef.current.height > 0 ? hostSizeRef.current.height : hostRect.height,
        };
        const placement = placementForRequest(latestRequest, anchor, hostSize, insetsRef.current);
        if (!placement) return;

        const next: ActiveDropdown = { request: latestRequest, anchor, hostSize, placement };
        activeRef.current = next;
        setActive(next);
    }, []);

    useEffect(() => {
        mountedRef.current = true;
        const keyboard = Keyboard as Partial<typeof Keyboard> | undefined;
        if (typeof keyboard?.addListener !== "function") {
            return () => {
                mountedRef.current = false;
                tokenRef.current += 1;
                inFlightRef.current = null;
                cancelPending();
            };
        }

        const onShow = () => {
            keyboardVisibleRef.current = true;
        };
        const onHide = () => {
            keyboardVisibleRef.current = false;
            const pending = pendingRef.current;
            if (!pending || pending.frameId !== null) return;
            if (pending.timer !== null) {
                clearTimeout(pending.timer);
                pending.timer = null;
            }
            const { token } = pending;
            pending.frameId = requestAnimationFrame(() => {
                const current = pendingRef.current;
                if (!current || current.token !== token) return;
                pendingRef.current = null;
                void mountDropdown(current.request, token);
            });
        };

        const subWillShow = keyboard.addListener("keyboardWillShow", onShow);
        const subDidShow = keyboard.addListener("keyboardDidShow", onShow);
        const subDidHide = keyboard.addListener("keyboardDidHide", onHide);
        return () => {
            mountedRef.current = false;
            tokenRef.current += 1;
            inFlightRef.current = null;
            cancelPending();
            subWillShow.remove();
            subDidShow.remove();
            subDidHide.remove();
        };
    }, [cancelPending, mountDropdown]);

    const activeId = active?.request.id ?? null;
    useEffect(() => {
        if (activeId) {
            pendingFocusRestoreRef.current = null;
            const target = initialOptionRef.current;
            if (target) {
                focusAccessibilityNode(target);
            }
            return;
        }
        const restoreTarget = pendingFocusRestoreRef.current;
        if (restoreTarget) {
            pendingFocusRestoreRef.current = null;
            focusAccessibilityNode(restoreTarget);
        }
    }, [activeId]);

    const handleHostLayout = useCallback(
        (event: LayoutChangeEvent) => {
            const { width, height } = event.nativeEvent.layout;
            const prev = hostSizeRef.current;
            const resized =
                prev.width > 0 &&
                prev.height > 0 &&
                (Math.abs(prev.width - width) > 1 || Math.abs(prev.height - height) > 1);
            hostSizeRef.current = { width, height };
            if (resized) {
                dismiss();
            }
        },
        [dismiss],
    );

    const toggle = useCallback(
        (request: OpenDropdownRequest) => {
            const ownsOpenOrPending =
                activeRef.current?.request.id === request.id ||
                pendingRef.current?.request.id === request.id ||
                inFlightRef.current?.id === request.id;
            if (ownsOpenOrPending) {
                dismiss({ restoreFocus: true });
                return;
            }
            cancelPending();
            inFlightRef.current = null;
            activeRef.current = null;
            setActive(null);

            if (request.options.length === 0) return;

            tokenRef.current += 1;
            const token = tokenRef.current;

            if (keyboardVisibleRef.current) {
                if (typeof Keyboard.dismiss === "function") {
                    Keyboard.dismiss();
                }
                const timer = setTimeout(() => {
                    const current = pendingRef.current;
                    if (!current || current.token !== token) return;
                    pendingRef.current = null;
                    void mountDropdown(current.request, token);
                }, KEYBOARD_SETTLE_FALLBACK_MS);
                pendingRef.current = { token, request, timer, frameId: null };
                return;
            }

            void mountDropdown(request, token);
        },
        [cancelPending, dismiss, mountDropdown],
    );

    const refresh = useCallback((request: OpenDropdownRequest) => {
        if (pendingRef.current?.request.id === request.id) {
            pendingRef.current = { ...pendingRef.current, request };
        }
        if (inFlightRef.current?.id === request.id) {
            inFlightRef.current = { id: request.id, request };
        }
        setActive((prev) => {
            if (!prev || prev.request.id !== request.id) return prev;
            if (request.options.length === 0) {
                activeRef.current = null;
                return null;
            }
            if (
                prev.request.value === request.value &&
                prev.request.options === request.options &&
                prev.request.maxHeight === request.maxHeight &&
                prev.request.minWidth === request.minWidth &&
                prev.request.maxWidth === request.maxWidth &&
                prev.request.align === request.align &&
                prev.request.mode === request.mode &&
                prev.request.onSelect === request.onSelect
            ) {
                return prev;
            }
            const placement = placementForRequest(
                request,
                prev.anchor,
                prev.hostSize,
                insetsRef.current,
            );
            if (!placement) {
                activeRef.current = null;
                return null;
            }
            const next: ActiveDropdown = { ...prev, request, placement };
            activeRef.current = next;
            return next;
        });
    }, []);

    const dismissIfOwned = useCallback(
        (id: string) => {
            const ownsPending = pendingRef.current?.request.id === id;
            const ownsInFlight = inFlightRef.current?.id === id;
            if (ownsPending || ownsInFlight) {
                tokenRef.current += 1;
                inFlightRef.current = null;
                cancelPending();
            }
            if (activeRef.current?.request.id === id) {
                activeRef.current = null;
                setActive(null);
            }
        },
        [cancelPending],
    );

    const contextValue = useMemo(
        () => ({
            openId: active?.request.id ?? null,
            toggle,
            refresh,
            dismissIfOwned,
        }),
        [active?.request.id, toggle, refresh, dismissIfOwned],
    );

    const handleSelectOption = useCallback(
        (option: DropdownOption, ownerId: string, onSelect: (value: string) => void) => {
            if (option.disabled) return;
            if (activeRef.current?.request.id !== ownerId) return;
            const previousFocusTarget =
                activeRef.current.request.mode === "action"
                    ? null
                    : activeRef.current.request.focusRef.current;
            try {
                void Haptics.selectionAsync().catch(() => {});
            } catch {
                // Haptics may be unavailable in non-native environments.
            }
            tokenRef.current += 1;
            inFlightRef.current = null;
            cancelPending();
            activeRef.current = null;
            pendingFocusRestoreRef.current = previousFocusTarget;
            setActive(null);
            onSelect(option.value);
        },
        [cancelPending],
    );

    const wellWidth = active ? codeWellColumnWidth(active.request.options) : 0;
    const isActionMenu = active?.request.mode === "action";
    const focusIndex = active
        ? (() => {
              const selectedEnabled = active.request.options.findIndex(
                  (option) => option.value === active.request.value && !option.disabled,
              );
              if (selectedEnabled >= 0) return selectedEnabled;
              return active.request.options.findIndex((option) => !option.disabled);
          })()
        : -1;

    return (
        <View
            ref={hostRef}
            collapsable={false}
            onLayout={handleHostLayout}
            style={[styles.host, style]}>
            <View
                style={styles.host}
                accessibilityElementsHidden={active !== null}
                importantForAccessibility={active !== null ? "no-hide-descendants" : "auto"}>
                <DropdownHostContext.Provider value={contextValue}>
                    {children}
                </DropdownHostContext.Provider>
            </View>
            {active ? (
                <View pointerEvents="box-none" accessibilityViewIsModal style={styles.overlayLayer}>
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Dismiss menu"
                        onPress={() => dismiss({ restoreFocus: true })}
                        style={StyleSheet.absoluteFill}
                    />
                    <View
                        style={[
                            styles.popoverShadow,
                            {
                                top: active.placement.top,
                                left: active.placement.left,
                                width: active.placement.width,
                                shadowColor: theme.isLight ? theme.foreground : theme.background,
                                shadowOpacity: theme.isLight ? 0.16 : 0.4,
                            },
                        ]}>
                        <GlassSurface surface="dropdown" style={styles.popoverGlass}>
                            <ScrollView
                                style={{ maxHeight: active.placement.maxScrollHeight }}
                                contentContainerStyle={styles.popoverContent}
                                showsVerticalScrollIndicator={false}
                                keyboardShouldPersistTaps="handled">
                                {active.request.options.map((option, index) => {
                                    const selected =
                                        !isActionMenu && option.value === active.request.value;
                                    const toneColor =
                                        option.tone === "destructive"
                                            ? theme.destructive
                                            : option.tone === "warning"
                                              ? theme.warning
                                              : null;
                                    const iconColor =
                                        option.iconColor ??
                                        toneColor ??
                                        (selected
                                            ? theme.accent
                                            : popoverPalette.mutedForegroundColor);
                                    const isInitialFocusTarget = index === focusIndex;
                                    return (
                                        <View key={option.value}>
                                            {index > 0 && option.dividerBefore ? (
                                                <View
                                                    style={[
                                                        styles.optionDivider,
                                                        { backgroundColor: theme.hairline },
                                                    ]}
                                                />
                                            ) : null}
                                            <Pressable
                                                ref={
                                                    isInitialFocusTarget
                                                        ? initialOptionRef
                                                        : undefined
                                                }
                                                accessibilityRole="button"
                                                accessibilityLabel={option.label}
                                                accessibilityState={{
                                                    ...(isActionMenu ? null : { selected }),
                                                    disabled: option.disabled === true,
                                                }}
                                                disabled={option.disabled}
                                                onPress={() =>
                                                    handleSelectOption(
                                                        option,
                                                        active.request.id,
                                                        active.request.onSelect,
                                                    )
                                                }
                                                style={({ pressed }) => [
                                                    styles.optionRow,
                                                    (selected || pressed) && {
                                                        backgroundColor: theme.selectedOnCard,
                                                    },
                                                    option.disabled && styles.dimmed,
                                                ]}>
                                                {({ pressed }) => {
                                                    const highlighted = selected || pressed;
                                                    const labelColor =
                                                        toneColor ??
                                                        (highlighted
                                                            ? theme.selectedForeground
                                                            : popoverPalette.foregroundColor);
                                                    return (
                                                        <>
                                                            {option.codeWell ? (
                                                                <View
                                                                    style={[
                                                                        styles.codeWell,
                                                                        wellWidth > 0 && {
                                                                            minWidth: wellWidth,
                                                                        },
                                                                        {
                                                                            backgroundColor:
                                                                                selected
                                                                                    ? theme.accent
                                                                                    : theme.secondary,
                                                                        },
                                                                    ]}>
                                                                    <AppText
                                                                        weight="bold"
                                                                        mono
                                                                        numberOfLines={1}
                                                                        style={[
                                                                            styles.codeWellText,
                                                                            {
                                                                                color: selected
                                                                                    ? theme.accentForeground
                                                                                    : theme.secondaryMutedForeground,
                                                                            },
                                                                        ]}>
                                                                        {option.codeWell}
                                                                    </AppText>
                                                                </View>
                                                            ) : option.icon ? (
                                                                <View
                                                                    style={styles.leadingIconSlot}>
                                                                    <PenIcon
                                                                        name={option.icon}
                                                                        color={iconColor}
                                                                        size={15}
                                                                    />
                                                                </View>
                                                            ) : null}
                                                            <AppText
                                                                weight={
                                                                    selected
                                                                        ? "semibold"
                                                                        : "regular"
                                                                }
                                                                numberOfLines={1}
                                                                style={[
                                                                    styles.optionLabel,
                                                                    { color: labelColor },
                                                                ]}>
                                                                {option.label}
                                                            </AppText>
                                                            {option.meta ? (
                                                                <AppText
                                                                    mono
                                                                    numberOfLines={1}
                                                                    style={[
                                                                        styles.optionMeta,
                                                                        {
                                                                            color: highlighted
                                                                                ? theme.selectedForeground
                                                                                : popoverPalette.mutedForegroundColor,
                                                                        },
                                                                    ]}>
                                                                    {option.meta}
                                                                </AppText>
                                                            ) : null}
                                                            {isActionMenu ? null : (
                                                                <View style={styles.checkColumn}>
                                                                    {selected ? (
                                                                        <PenIcon
                                                                            name="check"
                                                                            color={theme.accent}
                                                                            size={14}
                                                                        />
                                                                    ) : null}
                                                                </View>
                                                            )}
                                                        </>
                                                    );
                                                }}
                                            </Pressable>
                                        </View>
                                    );
                                })}
                            </ScrollView>
                        </GlassSurface>
                    </View>
                </View>
            ) : null}
        </View>
    );
}

/**
 * Uses an enclosing `DropdownHost` when one is already mounted (e.g. `HomeSplit` sharing one
 * overlay across both iPad panes), and mounts a local host otherwise.
 */
export function EnsureDropdownHost({
    safeInsets,
    style,
    children,
}: DropdownHostProps): ReactElement {
    const existing = useContext(DropdownHostContext);
    if (existing) {
        return <View style={[styles.host, style]}>{children}</View>;
    }
    return (
        <DropdownHost safeInsets={safeInsets} style={style}>
            {children}
        </DropdownHost>
    );
}

export interface DropdownProps<T extends string = string> {
    /** Optional label rendered above the trigger (`Rubik-SemiBold`, `13 pt`). */
    label?: string;
    value: T | null;
    options: readonly DropdownOption<T>[];
    onSelect: (value: T) => void;
    placeholder?: string;
    disabled?: boolean;
    accessibilityLabel?: string;
    maxHeight?: number;
    style?: StyleProp<ViewStyle>;
}

/** TaskTray-style frosted dropdown trigger hosted by an enclosing `DropdownHost`. */
export function Dropdown<T extends string = string>({
    label,
    value,
    options,
    onSelect,
    placeholder = "Select…",
    disabled = false,
    accessibilityLabel,
    maxHeight,
    style,
}: DropdownProps<T>): ReactElement {
    const theme = useTheme();
    const { openId, toggle, refresh, dismissIfOwned } = useDropdownHost();
    const id = useId();
    const triggerRef = useRef<DropdownViewRef | null>(null);
    const triggerButtonRef = useRef<DropdownViewRef | null>(null);
    const onSelectRef = useRef(onSelect);
    const isOpen = openId === id;

    useEffect(() => {
        onSelectRef.current = onSelect;
    }, [onSelect]);

    const stableOnSelect = useCallback((next: string) => {
        onSelectRef.current(next as T);
    }, []);

    const selectedOption = useMemo(
        () => options.find((option) => option.value === value) ?? null,
        [options, value],
    );

    const request = useMemo<OpenDropdownRequest>(
        () => ({
            id,
            anchorRef: triggerRef,
            focusRef: triggerButtonRef,
            value,
            options,
            onSelect: stableOnSelect,
            maxHeight,
        }),
        [id, value, options, stableOnSelect, maxHeight],
    );

    useEffect(() => {
        refresh(request);
    }, [refresh, request]);

    useEffect(() => {
        if (disabled) {
            dismissIfOwned(id);
        }
    }, [disabled, dismissIfOwned, id]);

    useEffect(() => {
        return () => {
            dismissIfOwned(id);
        };
    }, [dismissIfOwned, id]);

    const handlePress = () => {
        if (disabled) return;
        toggle(request);
    };

    return (
        <View style={[styles.field, style]}>
            {label ? (
                <AppText weight="semibold" style={[styles.label, { color: theme.mutedForeground }]}>
                    {label}
                </AppText>
            ) : null}
            <View ref={triggerRef} collapsable={false}>
                <Pressable
                    ref={triggerButtonRef}
                    accessibilityRole="button"
                    accessibilityLabel={accessibilityLabel ?? label ?? placeholder}
                    accessibilityValue={{ text: selectedOption?.label ?? placeholder }}
                    accessibilityState={{ expanded: isOpen, disabled }}
                    disabled={disabled}
                    onPress={handlePress}
                    style={({ pressed }) => [
                        styles.trigger,
                        {
                            backgroundColor: theme.secondary,
                            borderColor: isOpen ? theme.accent : "transparent",
                        },
                        (pressed || disabled) && styles.dimmed,
                    ]}>
                    {selectedOption?.codeWell ? (
                        <View
                            style={[
                                styles.codeWell,
                                {
                                    backgroundColor: isOpen ? theme.accent : theme.card,
                                },
                            ]}>
                            <AppText
                                weight="bold"
                                mono
                                numberOfLines={1}
                                style={[
                                    styles.codeWellText,
                                    {
                                        color: isOpen
                                            ? theme.accentForeground
                                            : theme.mutedForeground,
                                    },
                                ]}>
                                {selectedOption.codeWell}
                            </AppText>
                        </View>
                    ) : selectedOption?.icon ? (
                        <View style={styles.leadingIconSlot}>
                            <PenIcon
                                name={selectedOption.icon}
                                color={selectedOption.iconColor ?? theme.secondaryForeground}
                                size={16}
                            />
                        </View>
                    ) : null}
                    <AppText
                        weight="medium"
                        numberOfLines={1}
                        style={[
                            styles.triggerValue,
                            {
                                color: selectedOption
                                    ? theme.secondaryForeground
                                    : theme.secondaryMutedForeground,
                            },
                        ]}>
                        {selectedOption ? selectedOption.label : placeholder}
                    </AppText>
                    {selectedOption?.meta ? (
                        <AppText
                            mono
                            numberOfLines={1}
                            style={[styles.triggerMeta, { color: theme.secondaryMutedForeground }]}>
                            {selectedOption.meta}
                        </AppText>
                    ) : null}
                    <PenIcon
                        name="chevron"
                        size={14}
                        turn={isOpen ? "up" : "down"}
                        color={isOpen ? theme.accent : theme.secondaryMutedForeground}
                    />
                </Pressable>
            </View>
        </View>
    );
}

const styles = StyleSheet.create({
    host: {
        flex: 1,
    },
    overlayLayer: {
        ...StyleSheet.absoluteFill,
        zIndex: 50,
    },
    popoverShadow: {
        position: "absolute",
        borderRadius: 14,
        shadowRadius: 16,
        shadowOffset: { width: 0, height: 8 },
    },
    popoverGlass: {
        borderRadius: 14,
        padding: DROPDOWN_OUTER_PADDING,
    },
    popoverContent: {
        gap: DROPDOWN_ROW_GAP,
    },
    optionDivider: {
        height: StyleSheet.hairlineWidth,
        marginVertical: 4,
        marginHorizontal: 6,
    },
    optionRow: {
        minHeight: DROPDOWN_ROW_HEIGHT,
        borderRadius: RADIUS.sm,
        paddingHorizontal: 10,
        paddingVertical: 7,
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
    },
    optionLabel: {
        flex: 1,
        fontSize: TYPE.sm,
    },
    optionMeta: {
        // A long branch leaves half the row to the name.
        maxWidth: "50%",
        fontSize: TYPE.xs,
    },
    checkColumn: {
        width: 18,
        height: 18,
        alignItems: "center",
        justifyContent: "center",
    },
    leadingIconSlot: {
        width: 20,
        height: 20,
        alignItems: "center",
        justifyContent: "center",
    },
    codeWell: {
        minWidth: 36,
        height: 22,
        borderRadius: 6,
        paddingHorizontal: 6,
        alignItems: "center",
        justifyContent: "center",
    },
    codeWellText: {
        fontSize: 11,
        letterSpacing: 0.35,
    },
    field: {
        marginBottom: 14,
    },
    label: {
        fontSize: TYPE.caption,
        marginBottom: 6,
    },
    trigger: {
        minHeight: CONTROL_HEIGHT.md,
        paddingHorizontal: 14,
        borderRadius: 14,
        borderWidth: 1.5,
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
    },
    triggerValue: {
        flex: 1,
        fontSize: TYPE.second,
    },
    triggerMeta: {
        // A long branch leaves half the row to the name.
        maxWidth: "50%",
        fontSize: TYPE.xs,
    },
    dimmed: {
        opacity: 0.55,
    },
});
