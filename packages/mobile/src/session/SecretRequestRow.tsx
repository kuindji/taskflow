import { memo, type ReactElement } from "react";
import { StyleSheet } from "react-native";

import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { TYPE } from "../ui/type";

/** One quiet line: what an agent asked for, and how it ended. */
export const SecretRequestRow = memo(function SecretRequestRow(props: {
    label: string;
    text: string;
}): ReactElement {
    const theme = useTheme();
    return (
        <AppText style={[styles.row, { color: theme.mutedForeground }]}>
            {props.label} · {props.text}
        </AppText>
    );
});

const styles = StyleSheet.create({
    row: { marginHorizontal: 16, marginVertical: 6, fontSize: TYPE.caption, lineHeight: 18 },
});
