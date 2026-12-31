import type { SdkTransport } from "@taskflow/session-ui/core";
import { MSG, type MobilePushRegisterResponse } from "@taskflow/shared";
import type { PushAddress, RelayTicketResponse } from "@taskflow/shared/push-relay";

import type { ConnectionController } from "./connection-controller";
import { pairingId } from "./machines";
import type { PushConnection, PushConnectionRelay } from "./push-sync";
import type { RelayStore } from "./relay-access";

/** The relay this app was built for. */
export interface PushRelay {
    url: string;
    store: RelayStore;
    requestTicket(address: PushAddress): Promise<RelayTicketResponse>;
    randomBytes(count: number): Promise<Uint8Array>;
}

function base64Url(bytes: Uint8Array): string {
    return btoa(String.fromCharCode(...bytes))
        .replaceAll("+", "-")
        .replaceAll("/", "_")
        .replaceAll("=", "");
}

function relayOf(device: string, relay: PushRelay): PushConnectionRelay {
    const { url, store } = relay;
    return {
        device,
        current: ({ token }) => store.current(device, token, url),
        async request(address) {
            const { ticket, renewAt } = await relay.requestTicket(address);
            return {
                device,
                url,
                token: address.token,
                ticket,
                renewAt,
                keyId: base64Url(await relay.randomBytes(8)),
                secret: base64Url(await relay.randomBytes(32)),
            };
        },
        add: store.add,
        confirm: store.confirm,
        drop: store.drop,
    };
}

/** The ready connection to the current machine; null without one. */
export function createPushConnection(deps: {
    controller: Pick<ConnectionController, "getReadyEpoch" | "getState">;
    transport: SdkTransport | null;
    relay: PushRelay | null;
}): PushConnection | null {
    const { controller, transport, relay } = deps;
    const epoch = controller.getReadyEpoch();
    if (epoch === 0 || !transport) return null;
    // Read once: the machine shown later can be another one, or be paired again.
    const state = controller.getState();
    const device = "machine" in state ? pairingId(state.machine.token) : null;
    return {
        // New for every ready socket, so a switch and a reconnect both end it.
        isCurrent: () => controller.getReadyEpoch() === epoch,
        send: (payload) =>
            transport.sendRequest<MobilePushRegisterResponse>(MSG.MOBILE_PUSH_REGISTER, payload),
        relay: relay && device ? relayOf(device, relay) : null,
    };
}
