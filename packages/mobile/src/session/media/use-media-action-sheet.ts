import { useSessionMedia, type MediaItem } from "@taskflow/session-ui/core";
import { useCallback } from "react";
import { ActionSheetIOS, Alert } from "react-native";

import { mediaErrorText } from "./media-error";
import { mediaActionsFor } from "./media-actions";
import { mediaActions } from "./media-actions-store";

/**
 * A media item's long-press sheet (Save to Photos, Share, Copy path, Copy link, Cancel); a failed
 * action shows an alert. `anchor` (a view's node handle) places the sheet's popover on iPad.
 * `tooLarge` (the caller already knows the file is over 50 MiB) leaves only the copy actions.
 */
export function useMediaActionSheet(): (
    item: MediaItem,
    anchor?: number | null,
    tooLarge?: boolean,
) => void {
    const media = useSessionMedia();
    const sessionId = media?.sessionId ?? "";
    const cache = media?.cache ?? null;
    return useCallback(
        (item, anchor, tooLarge) => {
            const actions = mediaActions();
            const list = tooLarge ? mediaActionsFor(item, true) : actions.actionsFor(item);
            if (list.length === 0) return;
            ActionSheetIOS.showActionSheetWithOptions(
                {
                    title: item.name,
                    options: [...list.map((action) => action.title), "Cancel"],
                    cancelButtonIndex: list.length,
                    ...(anchor ? { anchor } : {}),
                },
                (index) => {
                    const action = list[index];
                    if (action === undefined) return;
                    actions
                        .run(action.id, { sessionId, cache }, item)
                        .catch((error: unknown) =>
                            Alert.alert(
                                `Couldn't ${action.title.toLowerCase()}`,
                                mediaErrorText(error),
                            ),
                        );
                },
            );
        },
        [sessionId, cache],
    );
}
