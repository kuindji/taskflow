import { afterEach, describe, expect, test } from "bun:test";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MSG, type MediaUrlCreatePayload, type SdkMediaResource } from "@taskflow/shared";
import type { SdkSessionMedia, SdkTransport } from "../types";
import { useMediaUrl } from "./media-context";
import { SdkMediaProvider } from "./MediaContext";

// @ts-expect-error react act env flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: (() => void)[] = [];

afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
    document.body.innerHTML = "";
});

function fakeTransport() {
    const mints: MediaUrlCreatePayload[] = [];
    let reconnectHandlers = 0;
    const transport: SdkTransport = {
        sendRequest<TRes>(type: string, payload: unknown): Promise<TRes> {
            if (type !== MSG.MEDIA_URL_CREATE) return Promise.reject(new Error(type));
            const request = payload as MediaUrlCreatePayload;
            mints.push(request);
            const response = {
                url: `/api/media/t${mints.length}/a.png`,
                expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
            };
            return Promise.resolve(response as TRes);
        },
        subscribeEvents: () => () => {},
        onReconnect() {
            reconnectHandlers += 1;
            return () => {
                reconnectHandlers -= 1;
            };
        },
    };
    return { transport, mints, reconnectHandlers: () => reconnectHandlers };
}

const FILE: SdkMediaResource = { kind: "file", path: "/tmp/a.png" };

function Probe({ resource }: { resource: SdkMediaResource | null }) {
    const state = useMediaUrl(resource);
    return (
        <span data-testid="probe" data-status={state?.status ?? "none"}>
            {state?.url ?? ""}
        </span>
    );
}

function mount(): { root: Root; render: (node: ReactNode) => Promise<void> } {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    cleanups.push(() => act(() => root.unmount()));
    return {
        root,
        async render(node) {
            await act(async () => {
                root.render(node);
            });
        },
    };
}

function probe(): HTMLElement {
    const el = document.querySelector<HTMLElement>("[data-testid=probe]");
    if (!el) throw new Error("no probe");
    return el;
}

const MEDIA: SdkSessionMedia = {
    origin: "http://127.0.0.1:4000",
    readSupported: true,
    attachmentsSupported: false,
};

describe("SdkMediaProvider", () => {
    test("a file resource mints once through the transport and resolves against the origin", async () => {
        const { transport, mints } = fakeTransport();
        const { render } = mount();
        const tree = (
            <SdkMediaProvider sessionId="s1" transport={transport} media={MEDIA}>
                <Probe resource={{ kind: "file", path: "/tmp/a.png" }} />
            </SdkMediaProvider>
        );
        await render(tree);
        // A re-render hands a new resource object for the same file: no second mint.
        await render(tree);
        expect(mints).toEqual([{ sessionId: "s1", resource: FILE }]);
        expect(probe().dataset.status).toBe("ready");
        expect(probe().textContent).toBe("http://127.0.0.1:4000/api/media/t1/a.png");
    });

    test("a new origin or a change of support rebuilds the cache", async () => {
        const { transport, mints, reconnectHandlers } = fakeTransport();
        const { render } = mount();
        const at = (media: SdkSessionMedia) => (
            <SdkMediaProvider sessionId="s1" transport={transport} media={media}>
                <Probe resource={FILE} />
            </SdkMediaProvider>
        );
        await render(at({ ...MEDIA, readSupported: false }));
        expect(probe().dataset.status).toBe("unavailable");
        expect(mints).toHaveLength(0);

        await render(at(MEDIA));
        expect(mints).toHaveLength(1);
        expect(probe().textContent).toBe("http://127.0.0.1:4000/api/media/t1/a.png");

        await render(at({ ...MEDIA, origin: "http://127.0.0.1:5000" }));
        expect(mints).toHaveLength(2);
        expect(probe().textContent).toBe("http://127.0.0.1:5000/api/media/t2/a.png");
        // The old caches were disposed: one reconnect listener is left.
        expect(reconnectHandlers()).toBe(1);

        // The attach flag alone keeps the cache.
        await render(at({ ...MEDIA, origin: "http://127.0.0.1:5000", attachmentsSupported: true }));
        expect(mints).toHaveLength(2);
    });

    test("no media record shows minted media as unavailable; outside a provider too", async () => {
        const { transport, mints } = fakeTransport();
        const { render } = mount();
        await render(
            <SdkMediaProvider sessionId="s1" transport={transport} media={undefined}>
                <Probe resource={FILE} />
            </SdkMediaProvider>,
        );
        expect(probe().dataset.status).toBe("unavailable");
        await render(<Probe resource={FILE} />);
        expect(probe().dataset.status).toBe("unavailable");
        await render(<Probe resource={null} />);
        expect(probe().dataset.status).toBe("none");
        expect(mints).toHaveLength(0);
    });
});
