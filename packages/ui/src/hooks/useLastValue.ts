import { useState } from "react";

/**
 * The current value, or the last one there was. A dialog renders once more as it closes, and a
 * copy of that fades out, so text taken from cleared state would vanish early. For display
 * only: handlers must use the live value. Objects need a stable identity between renders.
 */
export function useLastValue<T>(value: T | null): T | null {
    const [last, setLast] = useState(value);
    if (value !== null && value !== last) setLast(value);
    return value ?? last;
}
