interface Rect {
    x: number;
    width: number;
}

/**
 * How many px of the container's bottom the keyboard covers, in window coordinates; 0 when the
 * keyboard (a floating one on iPad) sits beside the container instead of over it.
 */
export function keyboardOverlap(
    container: Rect & { y: number; height: number },
    keyboard: Rect & { top: number },
): number {
    const sideBySide =
        keyboard.x >= container.x + container.width || keyboard.x + keyboard.width <= container.x;
    if (sideBySide) return 0;
    return Math.max(0, container.y + container.height - keyboard.top);
}
