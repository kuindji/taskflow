/** How many px of the container's bottom the keyboard covers; `container` is in window coordinates. */
export function keyboardOverlap(
    container: { y: number; height: number },
    keyboardTop: number,
): number {
    return Math.max(0, container.y + container.height - keyboardTop);
}
