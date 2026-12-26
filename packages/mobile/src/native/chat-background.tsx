import { requireNativeView, requireOptionalNativeModule } from "expo";
import type { ReactElement, ReactNode } from "react";
import { View, type StyleProp, type ViewStyle } from "react-native";

interface ChatBackgroundProps {
    canvasColor: string;
    /** The ink of the tile. */
    tileColor: string;
    /** 0 leaves the plain canvas. */
    tileOpacity: number;
    style?: StyleProp<ViewStyle>;
    children?: ReactNode;
}

const NativeView = requireOptionalNativeModule("TaskflowTileBackground")
    ? requireNativeView<ChatBackgroundProps>("TaskflowTileBackground")
    : null;

/** The theme's background with a very faint tile, which doesn't scroll: behind chats and pages. */
export function ChatBackground(props: ChatBackgroundProps): ReactElement {
    if (NativeView) return <NativeView {...props} />;
    // An app built before the tile.
    return (
        <View style={[props.style, { backgroundColor: props.canvasColor }]}>{props.children}</View>
    );
}
