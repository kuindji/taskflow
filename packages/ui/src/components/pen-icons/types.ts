import type { PenIconName } from "./sources.generated";

export type PenTurn = "up" | "down" | "left";

export type PenIconProps = {
    name: PenIconName;
    turn?: PenTurn;
    className?: string;
    "aria-label"?: string;
};
