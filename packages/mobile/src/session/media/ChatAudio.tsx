import { useSessionMedia, type MediaItem } from "@taskflow/session-ui/core";
import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { useEffect, useRef, useState, type ReactElement } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { useTheme } from "../../theme/useTheme";
import { AppText } from "../../ui/AppText";
import { RADIUS } from "../../ui/tokens";
import { TYPE } from "../../ui/type";
import { MediaUnavailable } from "./MediaUnavailable";
import { playbackUri } from "./playback-uri";

type Phase = "idle" | "resolving" | "loaded" | "failed";

function clockTime(seconds: number): string {
    const whole = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
    const minutes = Math.floor(whole / 60);
    return `${minutes}:${String(whole % 60).padStart(2, "0")}`;
}

/**
 * A play/pause row for chat audio with its name and time. The player starts without a source:
 * nothing loads until the owner taps play (a resource then gets a fresh URL).
 */
export function ChatAudio(props: { item: MediaItem }): ReactElement {
    const { item } = props;
    const theme = useTheme();
    const media = useSessionMedia();
    const player = useAudioPlayer(null);
    const status = useAudioPlayerStatus(player);
    const [phase, setPhase] = useState<Phase>("idle");
    const mounted = useRef(true);

    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);

    // iOS reports a failed item (corrupt or unreachable audio) through `status.error`;
    // `playbackState` only describes the player.
    const itemFailed =
        phase === "loaded" && (status.error !== null || status.playbackState === "failed");
    if (phase === "failed" || itemFailed) {
        return <MediaUnavailable label="Audio unavailable" frame={{ width: "100%", height: 56 }} />;
    }

    const toggle = () => {
        if (phase === "idle") {
            setPhase("resolving");
            playbackUri(media, item).then(
                (uri) => {
                    if (!mounted.current) return;
                    try {
                        player.replace({ uri });
                        player.play();
                        setPhase("loaded");
                    } catch {
                        setPhase("failed");
                    }
                },
                () => {
                    if (mounted.current) setPhase("failed");
                },
            );
            return;
        }
        if (phase !== "loaded" || !status.isLoaded) return;
        if (status.playing) {
            player.pause();
            return;
        }
        const ended = status.duration > 0 && status.currentTime >= status.duration;
        if (ended) void player.seekTo(0);
        player.play();
    };

    const playing = phase === "loaded" && status.playing;
    const loading = phase === "resolving" || (phase === "loaded" && !status.isLoaded);
    const time = loading
        ? "Loading…"
        : phase === "loaded"
          ? `${clockTime(status.currentTime)} / ${clockTime(status.duration)}`
          : "Audio";

    return (
        <View style={[styles.row, { backgroundColor: theme.card }]}>
            <Pressable
                accessibilityRole="button"
                accessibilityLabel={playing ? `Pause ${item.name}` : `Play ${item.name}`}
                disabled={loading}
                hitSlop={8}
                onPress={toggle}
                style={[styles.button, { backgroundColor: theme.accent }]}>
                <AppText
                    weight="bold"
                    style={[styles.glyph, { color: theme.accentForeground }]}>
                    {playing ? "❚❚" : "▶"}
                </AppText>
            </Pressable>
            <View style={styles.text}>
                <AppText
                    weight="semibold"
                    numberOfLines={1}
                    style={[styles.name, { color: theme.cardForeground }]}>
                    {item.name}
                </AppText>
                <AppText style={[styles.time, { color: theme.mutedForeground }]}>{time}</AppText>
            </View>
        </View>
    );
}

const styles = StyleSheet.create({
    row: {
        width: "100%",
        maxWidth: 480,
        minHeight: 56,
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingHorizontal: 14,
        paddingVertical: 10,
        borderRadius: RADIUS.md,
    },
    button: {
        width: 36,
        height: 36,
        borderRadius: 18,
        alignItems: "center",
        justifyContent: "center",
    },
    glyph: { fontSize: TYPE.caption },
    text: { flex: 1, minWidth: 0 },
    name: { fontSize: TYPE.second },
    time: { fontSize: TYPE.caption, fontVariant: ["tabular-nums"] },
});
