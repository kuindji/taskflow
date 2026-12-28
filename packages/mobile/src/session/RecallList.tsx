import { useState, type ReactElement } from "react";
import { FlatList, Pressable, StyleSheet } from "react-native";

import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { Reveal } from "../ui/Reveal";
import { CONTROL_HEIGHT, RADIUS } from "../ui/tokens";
import { TYPE } from "../ui/type";

const ROW_HEIGHT = CONTROL_HEIGHT.md;
/** The half shows that there is more to scroll to. */
const MAX_ROWS = 3.5;
const MIN_ROWS = 1.5;
/** From the input up. Older ones keep the last, or they could hardly be read when scrolled to. */
const ROW_OPACITY = [1, 0.85, 0.64];

/** Earlier messages inside the composer's capsule, the newest right above the input. */
export function RecallList(props: {
    /** Newest first; null closes the list. */
    messages: string[] | null;
    /** The height the list may take. */
    room: number;
    /** Where the input's text starts. */
    textStart: number;
    onPick: (text: string) => void;
    /** Closing has finished. */
    onClosed: () => void;
}): ReactElement {
    const theme = useTheme();
    const { messages, room, textStart, onPick, onClosed } = props;
    /** Closing still shows the last messages. */
    const [shown, setShown] = useState(messages);
    if (messages && messages !== shown) setShown(messages);
    const maxRows = Math.min(MAX_ROWS, Math.max(MIN_ROWS, room / ROW_HEIGHT));
    return (
        <Reveal
            open={messages !== null}
            onClosed={() => {
                setShown(null);
                onClosed();
            }}>
            {shown ? (
                <FlatList
                    inverted
                    data={shown}
                    keyExtractor={(text) => text}
                    keyboardShouldPersistTaps="always"
                    showsVerticalScrollIndicator={false}
                    getItemLayout={(_, index) => ({
                        length: ROW_HEIGHT,
                        offset: ROW_HEIGHT * index,
                        index,
                    })}
                    style={{ height: Math.min(shown.length, maxRows) * ROW_HEIGHT }}
                    renderItem={({ item: text, index }) => (
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={text}
                            accessibilityHint="Puts this message into the input"
                            onPress={() => onPick(text)}
                            style={({ pressed }) => [
                                styles.row,
                                {
                                    paddingLeft: textStart,
                                    opacity: ROW_OPACITY[index] ?? ROW_OPACITY.at(-1),
                                },
                                pressed && { backgroundColor: theme.selectedOnCard },
                            ]}>
                            <AppText
                                numberOfLines={1}
                                style={{ fontSize: TYPE.sm, color: theme.cardForeground }}>
                                {text}
                            </AppText>
                        </Pressable>
                    )}
                />
            ) : null}
        </Reveal>
    );
}

const styles = StyleSheet.create({
    row: {
        height: ROW_HEIGHT,
        justifyContent: "center",
        paddingRight: 14,
        borderRadius: RADIUS.md,
    },
});
