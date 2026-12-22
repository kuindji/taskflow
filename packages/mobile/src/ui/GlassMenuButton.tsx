import { useCallback, useEffect, useId, useMemo, useRef, type ReactElement } from "react";
import { View, type StyleProp, type ViewStyle } from "react-native";

import {
    useDropdownHost,
    type DropdownOption,
    type DropdownViewRef,
    type OpenDropdownRequest,
} from "./dropdown-context";
import { GlassIconButton } from "./GlassSurface";
import type { MobilePenIconName } from "./pen-icons.generated";

const DEFAULT_MENU_MIN_WIDTH = 216;
const DEFAULT_MENU_MAX_WIDTH = 264;

interface GlassMenuButtonProps<T extends string = string> {
    options: readonly DropdownOption<T>[];
    onSelect: (value: T) => void;
    accessibilityLabel: string;
    icon?: MobilePenIconName;
    color?: string;
    size?: number;
    iconSize?: number;
    bare?: boolean;
    disabled?: boolean;
    minWidth?: number;
    maxWidth?: number;
    align?: "start" | "end";
    /** Incrementing or changing this key dismisses the menu if open (e.g. on route blur). */
    dismissKey?: string | number;
    /** Called right before toggling the menu open so callers can refresh timestamps or state. */
    onBeforeOpen?: () => void;
    style?: StyleProp<ViewStyle>;
}

/**
 * Circular frosted-glass `…` button that opens an action popover inside the nearest `DropdownHost`.
 * Works both standalone and inside a `GlassPillGroup`.
 */
export function GlassMenuButton<T extends string = string>({
    options,
    onSelect,
    accessibilityLabel,
    icon = "more",
    color,
    size,
    iconSize,
    bare,
    disabled = false,
    minWidth = DEFAULT_MENU_MIN_WIDTH,
    maxWidth = DEFAULT_MENU_MAX_WIDTH,
    align = "end",
    dismissKey,
    onBeforeOpen,
    style,
}: GlassMenuButtonProps<T>): ReactElement {
    const { openId, toggle, refresh, dismissIfOwned } = useDropdownHost();
    const id = useId();
    const anchorRef = useRef<DropdownViewRef | null>(null);
    const buttonRef = useRef<DropdownViewRef | null>(null);
    const onSelectRef = useRef(onSelect);
    const isOpen = openId === id;

    useEffect(() => {
        onSelectRef.current = onSelect;
    }, [onSelect]);

    const stableOnSelect = useCallback((next: string) => {
        onSelectRef.current(next as T);
    }, []);

    const request = useMemo<OpenDropdownRequest>(
        () => ({
            id,
            anchorRef,
            focusRef: buttonRef,
            value: null,
            options,
            onSelect: stableOnSelect,
            minWidth,
            maxWidth,
            align,
            mode: "action",
        }),
        [id, options, stableOnSelect, minWidth, maxWidth, align],
    );

    useEffect(() => {
        refresh(request);
    }, [refresh, request]);

    useEffect(() => {
        if (disabled || options.length === 0) {
            dismissIfOwned(id);
        }
    }, [disabled, options.length, dismissIfOwned, id]);

    useEffect(() => {
        if (dismissKey !== undefined) {
            dismissIfOwned(id);
        }
    }, [dismissKey, dismissIfOwned, id]);

    useEffect(() => {
        return () => {
            dismissIfOwned(id);
        };
    }, [dismissIfOwned, id]);

    const handlePress = () => {
        if (disabled || options.length === 0) return;
        if (!isOpen) onBeforeOpen?.();
        toggle(request);
    };

    return (
        <View ref={anchorRef} collapsable={false}>
            <GlassIconButton
                buttonRef={buttonRef}
                icon={icon}
                color={color}
                size={size}
                iconSize={iconSize}
                bare={bare}
                disabled={disabled || options.length === 0}
                accessibilityLabel={accessibilityLabel}
                accessibilityExpanded={isOpen}
                onPress={handlePress}
                style={style}
            />
        </View>
    );
}
