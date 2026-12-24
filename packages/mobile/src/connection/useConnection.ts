import type { CssVariables } from "@taskflow/shared";
import type { SdkSessionMedia, SdkTransport } from "@taskflow/session-ui/core";
import { createContext, useContext } from "react";

import type { ConnectionController, ConnectionState } from "../lib/connection-controller";
import type { SavedMachine } from "../lib/machines";
import type { EventTap } from "./app-connection";

export interface ConnectionContextValue {
    state: ConnectionState;
    controller: ConnectionController;
    machines: SavedMachine[];
    /** The session-store key of the live connection. */
    backendId: string | null;
    /** The gated transport of the live connection; features never get the raw client. */
    transport: SdkTransport | null;
    /** Loads archived tasks through the shared deduplicated loader; resolves true on success. */
    refreshArchived: () => Promise<boolean>;
    /** Loads the machine's data and theme again, as on connect; use it to retry a failed load. */
    reloadData: () => Promise<void>;
    /** Tracks whether a task workspace is open so reconnects reload archived tasks only then. */
    setTaskWorkspaceOpen: (open: boolean) => void;
    /** Routes live events through `tap` before the store applies them; null removes it. */
    setEventTap: (tap: EventTap | null) => void;
    /** A view shows the chat until the returned function runs; then an unsent answer is listed. */
    chatShown: (sessionKey: string) => () => void;
    /** The owner left the chat although it is still shown: an unsent answer is listed now. */
    chatLeft: (sessionKey: string) => void;
    /** Settles when every unsent text is stored on this device. */
    flushDrafts: () => Promise<void>;
    /** 0 while the connection isn't ready; new for every ready socket (see `getReadyEpoch`). */
    readyEpoch: number;
    /** Chat media facts from the last accepted handshake; null until then. */
    media: SdkSessionMedia | null;
    /** This app can open terminals on the machine; false until the first accepted handshake. */
    terminalsSupported: boolean;
    /** The machine's `process.platform`, from the last accepted handshake. */
    platform: string;
    /** Resolved CSS variables of the connected machine's theme, including machine overrides. */
    themeCss: CssVariables;
    /** Bumped on every machine switch, remove or revoke: key the navigator on it. */
    resetKey: number;
}

export const ConnectionContext = createContext<ConnectionContextValue | null>(null);

export function useConnection(): ConnectionContextValue {
    const value = useContext(ConnectionContext);
    if (!value) throw new Error("useConnection() needs a ConnectionProvider");
    return value;
}
