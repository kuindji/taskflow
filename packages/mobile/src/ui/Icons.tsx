import type { ReactElement } from "react";

import { PenIcon } from "./PenIcon";

/** Hand-drawn Pen chevron pointing right (or down when `rotated`). */
export function ChevronIcon(props: {
    color: string;
    size?: number;
    rotated?: boolean;
}): ReactElement {
    const size = Math.max(12, props.size ?? 12);
    return (
        <PenIcon
            name="chevron"
            color={props.color}
            size={size}
            turn={props.rotated ? "down" : undefined}
        />
    );
}

/** Hand-drawn Pen plus icon. */
export function PlusIcon(props: { color: string; size?: number }): ReactElement {
    return <PenIcon name="plus" color={props.color} size={props.size ?? 18} />;
}

/** Hand-drawn Pen monitor icon for the Machines header button. */
export function MachinesIcon(props: { color: string; size?: number }): ReactElement {
    return <PenIcon name="monitor" color={props.color} size={props.size ?? 20} />;
}

/** Hand-drawn Pen git-branch icon. */
export function BranchIcon(props: { color: string; size?: number }): ReactElement {
    return <PenIcon name="git-branch" color={props.color} size={props.size ?? 12} />;
}

/** Hand-drawn Pen settings icon (session options). */
export function SlidersIcon(props: {
    color: string;
    /** Kept for caller compatibility until Section 4 switches Composer directly to `PenIcon`. */
    fill?: string;
    size?: number;
}): ReactElement {
    return <PenIcon name="settings" color={props.color} size={props.size ?? 18} />;
}

/** Hand-drawn Pen photo-add icon (attach photos). */
export function PaperclipIcon(props: { color: string; size?: number }): ReactElement {
    return <PenIcon name="photo-add" color={props.color} size={props.size ?? 18} />;
}

/** Hand-drawn Pen maximize icon (open an inline HTML render full screen). */
export function ExpandIcon(props: { color: string; size?: number }): ReactElement {
    return <PenIcon name="maximize" color={props.color} size={props.size ?? 14} />;
}
