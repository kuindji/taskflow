import { createContext } from "react";

export interface AvailableHeight {
    /** The chat's height, with what the keyboard covers. */
    full: number;
    /** The part above the keyboard. */
    free: number;
}

/** Null until the chat has been laid out. */
export const AvailableHeightContext = createContext<AvailableHeight | null>(null);
