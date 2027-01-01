import { requireNativeView, requireOptionalNativeModule } from "expo";
import type { ReactElement, ReactNode } from "react";
import { View, type StyleProp, type ViewStyle } from "react-native";

interface BackSwipeGuardProps {
    style?: StyleProp<ViewStyle>;
    children?: ReactNode;
}

const NativeView = requireOptionalNativeModule("TaskflowBackSwipeGuard")
    ? requireNativeView<BackSwipeGuardProps>("TaskflowBackSwipeGuard")
    : null;

/** Drags that start inside it don't swipe the page back: for content the user turns or drags. */
export function BackSwipeGuard(props: BackSwipeGuardProps): ReactElement {
    if (NativeView) return <NativeView {...props} />;
    // An app built before the guard.
    return <View {...props} />;
}
