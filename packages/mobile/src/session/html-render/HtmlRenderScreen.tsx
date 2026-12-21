// Ported from t3code (MIT): apps/mobile/src/features/files/AttachmentDocumentBody.tsx at 6e8a3394 (full-screen HTML render modal).
import type { SdkHtmlRender } from "@taskflow/shared";
import { useMemo, useState, type ReactElement } from "react";
import { Modal, StyleSheet, useWindowDimensions, View, type ModalProps } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useConnection } from "../../connection/useConnection";
import { mobileHtmlRenderTheme } from "../../lib/html-render-theme";
import { GlassPillButton } from "../../ui/GlassSurface";
import { NavBar } from "../../ui/NavBar";
import { HtmlRenderView } from "./HtmlRenderView";

const FULL_SCREEN_GUTTER = 16;
const MODAL_ORIENTATIONS: ModalProps["supportedOrientations"] = [
    "portrait",
    "portrait-upside-down",
    "landscape",
    "landscape-left",
    "landscape-right",
];

/** Full-screen live HTML render in a native modal with a close button. */
export function HtmlRenderScreen(props: {
    render: SdkHtmlRender;
    onClose: () => void;
}): ReactElement {
    const insets = useSafeAreaInsets();
    const { width: windowWidth } = useWindowDimensions();
    const [layoutWidth, setLayoutWidth] = useState<number | null>(null);
    const { themeCss } = useConnection();
    const pageBackground = useMemo(
        () => mobileHtmlRenderTheme(themeCss).variables["--background"],
        [themeCss],
    );
    const contentWidth = Math.max(
        0,
        (layoutWidth ?? windowWidth - insets.left - insets.right) - FULL_SCREEN_GUTTER * 2,
    );

    return (
        <Modal
            visible
            presentationStyle="fullScreen"
            supportedOrientations={MODAL_ORIENTATIONS}
            animationType="slide"
            onRequestClose={props.onClose}>
            <View
                style={[
                    styles.root,
                    {
                        backgroundColor: pageBackground,
                        paddingTop: insets.top,
                        paddingBottom: insets.bottom,
                        paddingLeft: insets.left,
                        paddingRight: insets.right,
                    },
                ]}>
                <NavBar
                    floating={false}
                    title={props.render.title}
                    right={<GlassPillButton label="Close" onPress={props.onClose} />}
                />
                <View
                    style={styles.body}
                    onLayout={(event) => {
                        const next = event.nativeEvent.layout.width;
                        if (next > 0 && next !== layoutWidth) setLayoutWidth(next);
                    }}>
                    <HtmlRenderView render={props.render} nested={false} width={contentWidth} />
                </View>
            </View>
        </Modal>
    );
}

const styles = StyleSheet.create({
    root: { flex: 1 },
    body: { flex: 1 },
});
