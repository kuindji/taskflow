import { requireNativeView } from "expo";
import type { ReactElement } from "react";
import type { NativeSyntheticEvent, ViewProps } from "react-native";

import type { HomeTab } from "../lib/home-tabs";

interface NativeTabBarProps extends ViewProps {
    tabs: readonly { id: HomeTab; label: string }[];
    /** A count on a tab; none at zero. */
    badges?: Partial<Record<HomeTab, number>>;
    badgeColor: string;
    badgeTextColor: string;
    selectedTab: HomeTab;
    /** The selected tab's colour. */
    tint: string;
    dark: boolean;
    /** Only a tap calls this, never a change of `selectedTab`. */
    onSelect: (tab: HomeTab) => void;
}

const NativeView = requireNativeView<
    Omit<NativeTabBarProps, "onSelect"> & {
        onSelectTab: (event: NativeSyntheticEvent<{ tab: string }>) => void;
    }
>("TaskflowTabBar");

const NO_BADGES = {};

/**
 * The system tab bar, pinned to the bottom of this view. Give the view more height than the bar:
 * touches above the bar pass through to what is below.
 */
export function NativeTabBar({
    onSelect,
    badges = NO_BADGES,
    ...props
}: NativeTabBarProps): ReactElement {
    return (
        <NativeView
            {...props}
            badges={badges}
            onSelectTab={({ nativeEvent }) => {
                const tab = props.tabs.find(({ id }) => id === nativeEvent.tab);
                if (tab) onSelect(tab.id);
            }}
        />
    );
}
