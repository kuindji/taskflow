import { useEffect, useRef, type ReactElement } from "react";
import { View, type StyleProp, type ViewStyle } from "react-native";

import { GlassIconButton } from "./GlassSurface";
import type { MobilePenIconName } from "./pen-icons.generated";
import { useActionMenu, type ActionMenuSettings } from "./use-action-menu";

interface GlassMenuButtonProps<T extends string = string> extends ActionMenuSettings<T> {
    accessibilityLabel: string;
    icon?: MobilePenIconName;
    color?: string;
    size?: number;
    iconSize?: number;
    bare?: boolean;
    /** Called right before toggling the menu open so callers can refresh timestamps or state. */
    onBeforeOpen?: () => void;
    /** Called when the popover's open state transitions. */
    onOpenChange?: (open: boolean) => void;
    style?: StyleProp<ViewStyle>;
}

/**
 * Circular frosted-glass `…` button that opens an action popover inside the nearest `DropdownHost`.
 */
export function GlassMenuButton<T extends string = string>({
    accessibilityLabel,
    icon = "more",
    color,
    size,
    iconSize,
    bare,
    onBeforeOpen,
    onOpenChange,
    style,
    ...settings
}: GlassMenuButtonProps<T>): ReactElement {
    const { anchorRef, focusRef, isOpen, unavailable, toggle } = useActionMenu(settings);
    const wasOpenRef = useRef(false);

    useEffect(() => {
        if (wasOpenRef.current !== isOpen) {
            wasOpenRef.current = isOpen;
            onOpenChange?.(isOpen);
        }
    }, [isOpen, onOpenChange]);

    const handlePress = () => {
        if (unavailable) return;
        if (!isOpen) onBeforeOpen?.();
        toggle();
    };

    return (
        <View ref={anchorRef} collapsable={false}>
            <GlassIconButton
                buttonRef={focusRef}
                icon={icon}
                color={color}
                size={size}
                iconSize={iconSize}
                bare={bare}
                disabled={unavailable}
                accessibilityLabel={accessibilityLabel}
                accessibilityExpanded={isOpen}
                onPress={handlePress}
                style={style}
            />
        </View>
    );
}
