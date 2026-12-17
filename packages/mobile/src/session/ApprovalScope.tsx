import type { SdkPendingApprovalRequest } from "@taskflow/shared";
import { useState, type ReactElement } from "react";
import { StyleSheet, Text, View } from "react-native";

import { detailMayClip } from "../lib/approval-detail";
import { FONT_CODE } from "../theme/ThemeProvider";
import { useTheme } from "../theme/useTheme";
import { TextButton } from "../ui/Button";
import { TYPE } from "../ui/type";

const DETAIL_LINES = 4;

/** What an approval grants: the command, the file, the reason text and a truncation warning. */
export function ApprovalScope(props: { request: SdkPendingApprovalRequest }): ReactElement {
    const theme = useTheme();
    const { request } = props;
    const [detailOpen, setDetailOpen] = useState(false);
    // Clamp only where "Show more" is offered, so no detail is ever hidden without a way to read it.
    const clampable = request.detail ? detailMayClip(request.detail, DETAIL_LINES) : false;

    return (
        <>
            {request.command ? (
                <Text
                    selectable
                    style={[
                        styles.code,
                        { color: theme.foreground, backgroundColor: theme.background },
                    ]}>
                    {request.command}
                </Text>
            ) : null}
            {request.filePath ? (
                <Text selectable style={[styles.path, { color: theme.mutedForeground }]}>
                    {request.filePath}
                </Text>
            ) : null}
            {request.detail ? (
                <View>
                    <Text
                        numberOfLines={clampable && !detailOpen ? DETAIL_LINES : undefined}
                        style={[styles.detail, { color: theme.mutedForeground }]}>
                        {request.detail}
                    </Text>
                    {clampable ? (
                        <TextButton
                            label={detailOpen ? "Show less" : "Show more"}
                            onPress={() => setDetailOpen(!detailOpen)}
                        />
                    ) : null}
                </View>
            ) : null}
            {request.detailTruncated ? (
                <Text style={[styles.detail, { color: theme.warning }]}>
                    Request details were truncated due to size limits.
                </Text>
            ) : null}
        </>
    );
}

const styles = StyleSheet.create({
    code: { fontFamily: FONT_CODE, fontSize: 14, padding: 10, borderRadius: 10 },
    path: { fontFamily: FONT_CODE, fontSize: 13 },
    detail: { fontSize: TYPE.caption, lineHeight: 18 },
});
