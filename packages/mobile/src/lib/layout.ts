export const REGULAR_WIDTH_MIN = 700;

export function isRegularWidth(windowWidth: number): boolean {
    return windowWidth >= REGULAR_WIDTH_MIN;
}
