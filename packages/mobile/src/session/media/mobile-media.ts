import { createContext, useContext } from "react";

export interface MobileMedia {
    /**
     * New for every ready socket of the connection (never 0): keys native markdown so images
     * that failed while offline resolve again after a reconnect.
     */
    generation: number;
}

export const MobileMediaContext = createContext<MobileMedia>({ generation: 0 });

export function useMobileMedia(): MobileMedia {
    return useContext(MobileMediaContext);
}
