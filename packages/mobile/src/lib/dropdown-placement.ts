export interface DropdownRect {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

export interface DropdownSize {
    readonly width: number;
    readonly height: number;
}

export interface DropdownSafeInsets {
    readonly top: number;
    readonly bottom: number;
    readonly left: number;
    readonly right: number;
}

export interface DropdownPlacementInput {
    readonly anchor: DropdownRect;
    readonly hostSize: DropdownSize;
    readonly safeInsets?: Partial<DropdownSafeInsets>;
    readonly itemCount: number;
    readonly hasDivider?: boolean;
    /** Explicit number of section dividers; defaults to `hasDivider ? 1 : 0`. */
    readonly dividerCount?: number;
    readonly maxHeight?: number;
    readonly minWidth?: number;
    readonly maxWidth?: number;
    /** Horizontal alignment relative to the anchor (`"start"` aligns left edges; `"end"` aligns right edges). */
    readonly align?: "start" | "end";
    readonly gap?: number;
    readonly edgeInset?: number;
}

export interface DropdownPlacement {
    readonly top: number;
    readonly left: number;
    readonly width: number;
    readonly maxScrollHeight: number;
    readonly flippedAbove: boolean;
}

export const DROPDOWN_OUTER_PADDING = 5;
export const DROPDOWN_ROW_HEIGHT = 40;
export const DROPDOWN_ROW_GAP = 2;
export const DROPDOWN_DIVIDER_HEIGHT = 9;
const DEFAULT_MAX_HEIGHT = 320;
const DEFAULT_GAP = 6;
const DEFAULT_EDGE_INSET = 10;

function isFinitePositive(n: number): boolean {
    return Number.isFinite(n) && n > 0;
}

function finiteNonNegative(n: number | undefined, fallback = 0): number {
    return n !== undefined && Number.isFinite(n) ? Math.max(0, n) : fallback;
}

/**
 * Converts a window-space trigger rectangle into coordinates relative to its
 * `DropdownHost` container (e.g. a centered iPad `pageSheet` modal).
 */
export function toHostRelativeRect(
    triggerInWindow: DropdownRect,
    hostInWindow: DropdownRect,
): DropdownRect | null {
    if (
        !Number.isFinite(triggerInWindow.x) ||
        !Number.isFinite(triggerInWindow.y) ||
        !isFinitePositive(triggerInWindow.width) ||
        !isFinitePositive(triggerInWindow.height) ||
        !Number.isFinite(hostInWindow.x) ||
        !Number.isFinite(hostInWindow.y) ||
        !isFinitePositive(hostInWindow.width) ||
        !isFinitePositive(hostInWindow.height)
    ) {
        return null;
    }
    return {
        x: triggerInWindow.x - hostInWindow.x,
        y: triggerInWindow.y - hostInWindow.y,
        width: triggerInWindow.width,
        height: triggerInWindow.height,
    };
}

/**
 * Computes host-relative popover geometry for a sheet-hosted TaskTray dropdown.
 * Opens below the trigger when it fits (or when space below >= space above),
 * otherwise flips above, and clamps strictly inside `hostSize` minus `safeInsets`.
 * Returns `null` for zero, negative, or non-finite anchor/host geometry or empty menus.
 */
export function computeDropdownPlacement(input: DropdownPlacementInput): DropdownPlacement | null {
    const { anchor, hostSize, safeInsets, itemCount } = input;
    if (
        !Number.isFinite(anchor.x) ||
        !Number.isFinite(anchor.y) ||
        !isFinitePositive(anchor.width) ||
        !isFinitePositive(anchor.height) ||
        !isFinitePositive(hostSize.width) ||
        !isFinitePositive(hostSize.height) ||
        !Number.isFinite(itemCount) ||
        itemCount <= 0
    ) {
        return null;
    }

    const gap = finiteNonNegative(input.gap, DEFAULT_GAP);
    const edgeInset = finiteNonNegative(input.edgeInset, DEFAULT_EDGE_INSET);
    const maxHeight = isFinitePositive(input.maxHeight ?? DEFAULT_MAX_HEIGHT)
        ? (input.maxHeight ?? DEFAULT_MAX_HEIGHT)
        : DEFAULT_MAX_HEIGHT;

    const insetTop = finiteNonNegative(safeInsets?.top);
    const insetBottom = finiteNonNegative(safeInsets?.bottom);
    const insetLeft = finiteNonNegative(safeInsets?.left);
    const insetRight = finiteNonNegative(safeInsets?.right);

    const safeLeft = insetLeft + edgeInset;
    const safeRight = Math.max(safeLeft + 1, hostSize.width - insetRight - edgeInset);
    const maxAllowedWidth = Math.max(1, safeRight - safeLeft);

    let desiredWidth = anchor.width;
    if (input.minWidth !== undefined && isFinitePositive(input.minWidth)) {
        desiredWidth = Math.max(desiredWidth, input.minWidth);
    }
    if (input.maxWidth !== undefined && isFinitePositive(input.maxWidth)) {
        desiredWidth = Math.min(desiredWidth, input.maxWidth);
    }
    const width = Math.min(maxAllowedWidth, Math.max(1, desiredWidth));

    const rawLeft = input.align === "end" ? anchor.x + anchor.width - width : anchor.x;
    const maxLeft = Math.max(safeLeft, safeRight - width);
    const left = Math.min(maxLeft, Math.max(safeLeft, rawLeft));

    const count = Math.floor(itemCount);
    const dividers =
        input.dividerCount !== undefined
            ? finiteNonNegative(input.dividerCount)
            : input.hasDivider
              ? 1
              : 0;

    const estimatedContentHeight =
        count * DROPDOWN_ROW_HEIGHT +
        Math.max(0, count - 1) * DROPDOWN_ROW_GAP +
        dividers * DROPDOWN_DIVIDER_HEIGHT;
    const idealTotalHeight = estimatedContentHeight + DROPDOWN_OUTER_PADDING * 2;
    const desiredTotalHeight = Math.min(maxHeight, idealTotalHeight);

    const topLimit = insetTop + edgeInset;
    const bottomLimit = Math.max(topLimit + 1, hostSize.height - insetBottom - edgeInset);
    const maxSafeHeight = Math.max(1, bottomLimit - topLimit);

    const belowTop = Math.max(topLimit, anchor.y + anchor.height + gap);
    const availableBelow = Math.max(0, bottomLimit - belowTop);

    const aboveBottom = Math.min(bottomLimit, anchor.y - gap);
    const availableAbove = Math.max(0, aboveBottom - topLimit);

    const flippedAbove = !(
        availableBelow >= desiredTotalHeight || availableBelow >= availableAbove
    );
    const availableOnChosenSide = flippedAbove ? availableAbove : availableBelow;
    const totalHeight = Math.min(
        desiredTotalHeight,
        availableOnChosenSide > 0 ? availableOnChosenSide : maxSafeHeight,
    );

    const maxScrollHeight = Math.max(1, Math.floor(totalHeight - DROPDOWN_OUTER_PADDING * 2));
    const rawTop = flippedAbove ? aboveBottom - totalHeight : belowTop;
    const maxTop = Math.max(topLimit, bottomLimit - totalHeight);
    const top = Math.min(maxTop, Math.max(topLimit, rawTop));

    return {
        top,
        left,
        width,
        maxScrollHeight,
        flippedAbove,
    };
}
