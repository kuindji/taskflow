import { detailMayClip } from "@taskflow/session-ui/core";
import { mixColors, type SdkPendingApprovalRequest } from "@taskflow/shared";
import { useState, type ReactElement } from "react";
import { StyleSheet, View } from "react-native";

import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { TextButton } from "../ui/Button";
import { TYPE } from "../ui/type";

const DETAIL_LINES = 4;

/** What an approval grants: the command, the file, the reason text and a truncation warning. */
export function ApprovalScope(props: {
    request: SdkPendingApprovalRequest;
    tint?: string;
}): ReactElement {
    const theme = useTheme();
    const { request } = props;
    const [detailOpen, setDetailOpen] = useState(false);
    // Clamp only where "Show more" is offered, so no detail is ever hidden without a way to read it.
    const clampable = request.detail ? detailMayClip(request.detail, DETAIL_LINES) : false;
    const wellBackground = mixColors(theme.background, props.tint ?? theme.warningTint, 0.68);

    return (
        <>
            {request.command ? (
                <View style={[styles.codeWell, { backgroundColor: wellBackground }]}>
                    <AppText mono selectable style={[styles.code, { color: theme.foreground }]}>
                        {request.command}
                    </AppText>
                </View>
            ) : null}
            {request.filePath ? (
                <AppText mono selectable style={[styles.path, { color: theme.mutedForeground }]}>
                    {request.filePath}
                </AppText>
            ) : null}
            {request.detail ? (
                <View>
                    <AppText
                        numberOfLines={clampable && !detailOpen ? DETAIL_LINES : undefined}
                        style={[styles.detail, { color: theme.mutedForeground }]}>
                        {request.detail}
                    </AppText>
                    {clampable ? (
                        <TextButton
                            label={detailOpen ? "Show less" : "Show more"}
                            onPress={() => setDetailOpen(!detailOpen)}
                        />
                    ) : null}
                </View>
            ) : null}
            {request.detailTruncated ? (
                <AppText style={[styles.detail, { color: theme.warning }]}>
                    Request details were truncated due to size limits.
                </AppText>
            ) : null}
        </>
    );
}

const styles = StyleSheet.create({
    codeWell: { paddingHorizontal: 12, paddingVertical: 10, borderRadius: 12 },
    code: { fontSize: 13.5, lineHeight: 19 },
    path: { fontSize: 12.5, lineHeight: 18 },
    detail: { fontSize: TYPE.caption, lineHeight: 18 },
});
