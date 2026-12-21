// Ported from t3code (MIT): apps/mobile/src/components/MediaVideoPlayer.tsx at 9fee7d719e (the URL resolved when play is requested, VideoView with native controls, status "error" → unavailable).
import { useSessionMedia, type MediaItem } from "@taskflow/session-ui/core";
import { useEvent } from "expo";
import { useVideoPlayer, VideoView } from "expo-video";
import { useState, type ReactElement } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { useTheme } from "../../theme/useTheme";
import { AppText } from "../../ui/AppText";
import { RADIUS } from "../../ui/tokens";
import { TYPE } from "../../ui/type";
import { MediaUnavailable } from "./MediaUnavailable";
import { playbackUri } from "./playback-uri";

type Playback =
    | { status: "idle" }
    | { status: "resolving" }
    | { status: "ready"; uri: string }
    | { status: "failed" };

/** The player, created only once the URL is known; it starts playing at once. */
function LoadedVideo(props: { uri: string }): ReactElement {
    const player = useVideoPlayer({ uri: props.uri, contentType: "progressive" }, (created) => {
        created.play();
    });
    const { status } = useEvent(player, "statusChange", { status: player.status });
    if (status === "error") return <MediaUnavailable label="Video unavailable" />;
    return (
        <VideoView
            player={player}
            nativeControls
            contentFit="contain"
            allowsPictureInPicture={false}
            style={styles.fill}
        />
    );
}

/**
 * A chat video in a 16:9 frame. Nothing loads until the owner taps play (a resource then gets
 * a fresh URL); the native controls take over from there.
 */
export function ChatVideo(props: { item: MediaItem }): ReactElement {
    const { item } = props;
    const theme = useTheme();
    const media = useSessionMedia();
    const [playback, setPlayback] = useState<Playback>({ status: "idle" });

    if (playback.status === "failed") return <MediaUnavailable label="Video unavailable" />;

    const play = () => {
        setPlayback({ status: "resolving" });
        playbackUri(media, item).then(
            (uri) => setPlayback({ status: "ready", uri }),
            () => setPlayback({ status: "failed" }),
        );
    };

    return (
        <View style={[styles.frame, { backgroundColor: theme.card }]}>
            {playback.status === "ready" ? (
                <LoadedVideo uri={playback.uri} />
            ) : (
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Play video ${item.name}`}
                    disabled={playback.status === "resolving"}
                    onPress={play}
                    style={styles.poster}>
                    <View style={[styles.playButton, { backgroundColor: theme.accent }]}>
                        <AppText
                            weight="bold"
                            style={[styles.playGlyph, { color: theme.accentForeground }]}>
                            ▶
                        </AppText>
                    </View>
                    <AppText
                        weight="medium"
                        numberOfLines={1}
                        style={[styles.name, { color: theme.mutedForeground }]}>
                        {playback.status === "resolving" ? "Loading…" : item.name}
                    </AppText>
                </Pressable>
            )}
        </View>
    );
}

const styles = StyleSheet.create({
    frame: {
        width: "100%",
        maxWidth: 480,
        aspectRatio: 16 / 9,
        borderRadius: RADIUS.md,
        overflow: "hidden",
    },
    fill: { width: "100%", height: "100%" },
    poster: { flex: 1, alignItems: "center", justifyContent: "center", gap: 8, padding: 12 },
    playButton: {
        width: 48,
        height: 48,
        borderRadius: 24,
        alignItems: "center",
        justifyContent: "center",
    },
    playGlyph: { fontSize: 18, marginLeft: 3 },
    name: { fontSize: TYPE.caption, maxWidth: "100%" },
});
