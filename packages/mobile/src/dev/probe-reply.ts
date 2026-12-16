/** A fixed ~4 KB agent reply for the markdown streaming probe. */
export const PROBE_REPLY = `## What changed

The reconnect path now keeps the session view mounted while the socket redials. Three pieces moved:

1. **Lifecycle signals** come from \`AppState\` and \`expo-network\`, not from the window.
2. The *handshake deadline* closes a socket that never opens, so the policy can retry.
3. Pending requests reject with \`connection lost\` when their socket retires.

See [the plan](https://github.com/kuindji/taskflow) for the full list.

### Where the code lives

- \`packages/mobile-core/src/mobile-client.ts\`: the client and its reconnect policy
- \`packages/mobile/src/native/websocket.ts\`: the URLSession socket
- \`packages/mobile/src/lib/websocket-events.ts\`: the event mapper, tested with \`bun test\`
  - nested: events for a retired id are dropped
  - nested: a close without a code maps to \`1006\`

\`\`\`ts
export class NativeSocketRouter {
    private readonly sockets = new Map<number, NativeSocket>();

    constructor(private readonly native: NativeSocketModule) {
        native.addListener("open", (event) => this.sockets.get(event.id)?.handleOpen());
        native.addListener("message", (event) => {
            this.sockets.get(event.id)?.handleMessage(event);
        });
        native.addListener("error", (event) => {
            this.sockets.get(event.id)?.handleError(event);
        });
        native.addListener("close", (event) => {
            this.sockets.get(event.id)?.handleClose(event);
        });
    }

    open(url: string, protocols: string[]): MobileWebSocketLike {
        const id = this.native.connect(url, protocols);
        const socket = new NativeSocket(this.native, id, (closedId) => {
            this.sockets.delete(closedId);
        });
        this.sockets.set(id, socket);
        return socket;
    }
}

const ABNORMAL_CLOSURE = 1006;
const router = native === null ? null : new NativeSocketRouter(native);
export function isNativeWebSocketAvailable(): boolean {
    return router !== null;
}
\`\`\`

### Results

| Check | Simulator | iPhone |
| --- | --- | --- |
| Shared import | ok | ok |
| One React copy | ok | ok |
| Native socket | ok | pending |

> The background grace task keeps the socket alive for a short while after the app leaves the foreground, so a quick app switch doesn't redial.

#### Next steps

- [x] Port the WebSocket module
- [x] Port the background grace subscriber
- [ ] Pick the markdown renderer
- [ ] Measure streaming on the iPhone 15 Pro

Run \`bun run --cwd packages/mobile typecheck\` before you commit, then \`bun test packages/mobile/src/lib\`. If anything fails, read the error **before** retrying: most failures here are a stale dev client that needs \`bunx expo run:ios\` again.

### Why a native socket

React Native ships SocketRocket on iOS. It never negotiates compression and keeps a small frame limit, so a large snapshot or a long transcript arrived slowly and, past the limit, not at all. URLSession's \`URLSessionWebSocketTask\` lifts the limit to 128 MiB and offers *permessage-deflate* on every handshake. Taskflow's Bun server doesn't enable compression yet, so for now the gain is the frame limit and the background behaviour; turning compression on is a follow-up.

### Open questions

1. Should the token have an absolute cap from \`createdAt\`, on top of the sliding 90 days?
2. Is a 750 ms settle long enough before "is waiting for you" fires, on a slow network?
3. Do we want a per-device theme override, or is the machine's theme enough?

None of these block the next section. They are listed in the handoff so the owner can answer them when convenient.

That's everything for this step. The remaining work is the probe itself, which streams this reply about twenty times a second and counts dropped frames while it does.
`;
