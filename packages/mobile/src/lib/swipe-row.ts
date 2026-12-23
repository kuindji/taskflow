/** Width of the button a swiped row reveals. */
export const SWIPE_ACTION_WIDTH = 88;

const CLAIM_DISTANCE = 12;
const FLING_SPEED = 0.5;

/** Whether a drag is a leftward swipe rather than the start of a vertical scroll. */
export function claimsSwipe(dx: number, dy: number): boolean {
    return dx < -CLAIM_DISTANCE && Math.abs(dx) > 2 * Math.abs(dy);
}

/** Whether a row let go at `dx`, moving at `vx` points per millisecond, stays open. */
export function settlesOpen(dx: number, vx: number): boolean {
    if (Math.abs(vx) > FLING_SPEED) return vx < 0;
    return dx < -SWIPE_ACTION_WIDTH / 2;
}

type CloseRow = () => void;

export interface SwipeGroup {
    /** This row opens: another open one closes. */
    opened(row: CloseRow): void;
    /** This row closed itself. */
    closed(row: CloseRow): void;
    /** A touch started on this row, before the list hears of it through `touched`. */
    touchedRow(row: CloseRow): void;
    /** A touch started in the list: the open row closes unless the touch is on it. */
    touched(): void;
    /** Closes the open row. */
    close(): void;
}

/** Keeps at most one row of a list open. A row is known by its close function. */
export function createSwipeGroup(): SwipeGroup {
    let open: CloseRow | null = null;
    let touchedOpenRow = false;
    function close(): void {
        const row = open;
        open = null;
        row?.();
    }
    return {
        opened(row) {
            if (open === row) return;
            close();
            open = row;
        },
        closed(row) {
            if (open === row) open = null;
        },
        touchedRow(row) {
            touchedOpenRow = open === row;
        },
        touched() {
            const isOnOpenRow = touchedOpenRow;
            touchedOpenRow = false;
            if (!isOnOpenRow) close();
        },
        close,
    };
}
