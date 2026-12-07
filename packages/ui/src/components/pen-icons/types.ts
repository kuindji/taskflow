import type { PLUGIN_ICONS } from "./plugin-icons";
import type { PenIconName as SyncedIconName } from "./sources.generated";

/** Every Pen icon: the ones synced from BearingKind and the ones pen-icons/vite draws. */
export type PenIconName = SyncedIconName | keyof typeof PLUGIN_ICONS;

export type PenTurn = "up" | "down" | "left";

export type PenIconProps = {
    name: PenIconName;
    turn?: PenTurn;
    className?: string;
    "aria-label"?: string;
};
