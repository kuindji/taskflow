interface Rect {
    x: number;
    width: number;
}

/**
 * How many px of the container's bottom a docked keyboard covers, in window coordinates. A
 * floating iPad keyboard (its bottom is above the screen's) or one beside the container is not
 * docked under it, so nothing is reserved for it.
 */
export function keyboardOverlap(
    container: Rect & { y: number; height: number },
    keyboard: Rect & { top: number; height: number },
    screenHeight: number,
): number {
    const floating = keyboard.top + keyboard.height < screenHeight - 1;
    const sideBySide =
        keyboard.x >= container.x + container.width || keyboard.x + keyboard.width <= container.x;
    if (floating || sideBySide) return 0;
    return Math.max(0, container.y + container.height - keyboard.top);
}
