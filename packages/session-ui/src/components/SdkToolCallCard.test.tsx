import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import {
    MSG,
    type MediaUrlCreatePayload,
    type SdkFileReadItem,
    type SdkToolCallItem,
} from "@taskflow/shared";
import type { SdkSessionMedia, SdkTransport } from "../types";
import type { MediaItem } from "../media/media-items";
import { SdkMediaProvider } from "../media/MediaContext";
import { SdkToolCallCard, type SdkToolItem } from "./SdkToolCallCard";

// @ts-expect-error react act env flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: (() => void)[] = [];

afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
    document.body.innerHTML = "";
});

const MEDIA: SdkSessionMedia = {
    origin: "http://127.0.0.1:4000",
    readSupported: true,
    attachmentsSupported: false,
    htmlRenderSupported: false,
};

test("opening a card loads a deferred output once, and leaves a long one to its button", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    cleanups.push(() => act(() => root.unmount()));
    const loads: string[] = [];
    const onLoadDetail = (itemId: string, field: string) => loads.push(`${itemId}:${field}`);
    const command = (id: string, outputDeferred?: boolean): SdkToolItem => ({
        id,
        turnId: "t1",
        createdAt: "2026-12-29T10:00:00.000Z",
        kind: "command_execution",
        command: "bun test",
        status: "completed",
        output: "first lines",
        outputTruncated: true,
        outputDeferred,
    });
    const show = (item: SdkToolItem) =>
        act(() =>
            root.render(<SdkToolCallCard key={item.id} item={item} onLoadDetail={onLoadDetail} />),
        );
    const toggle = () =>
        act(() => container.querySelector<HTMLElement>("[aria-expanded]")?.click());

    show(command("deferred", true));
    expect(loads).toEqual([]);
    toggle();
    expect(loads).toEqual(["deferred:output"]);
    show(command("deferred", true));
    expect(loads).toEqual(["deferred:output"]);

    show(command("long"));
    toggle();
    expect(loads).toEqual(["deferred:output"]);
    expect(container.textContent).toContain("Load full output");
});

async function mount(item: SdkToolItem) {
    const mints: MediaUrlCreatePayload[] = [];
    const viewer: { items: MediaItem[]; index: number }[] = [];
    const transport: SdkTransport = {
        sendRequest<TRes>(type: string, payload: unknown): Promise<TRes> {
            if (type !== MSG.MEDIA_URL_CREATE) return Promise.reject(new Error(type));
            mints.push(payload as MediaUrlCreatePayload);
            const response = {
                url: `/api/media/t${mints.length}/file`,
                expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
                width: 800,
                height: 600,
            };
            return Promise.resolve(response as TRes);
        },
        subscribeEvents: () => () => {},
    };
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    cleanups.push(() => act(() => root.unmount()));
    const render = async (next: SdkToolItem) => {
        await act(async () => {
            root.render(
                <SdkMediaProvider
                    sessionId="s1"
                    transport={transport}
                    media={MEDIA}
                    openViewer={(items, index) => viewer.push({ items, index })}>
                    <SdkToolCallCard item={next} defaultExpanded />
                </SdkMediaProvider>,
            );
        });
        await act(async () => {
            await Promise.resolve();
        });
    };
    await render(item);
    return { container, mints, viewer, render };
}

function fileRead(status: SdkFileReadItem["status"]): SdkFileReadItem {
    return {
        id: "read-1",
        turnId: "turn-1",
        createdAt: "2026-12-18T00:00:00.000Z",
        kind: "file_read",
        path: "/tmp/a.png",
        status,
    };
}

describe("SdkToolCallCard media", () => {
    test("a running read of an image holds an empty frame and mints nothing", async () => {
        const { container, mints } = await mount(fileRead("running"));
        expect(mints).toHaveLength(0);
        expect(container.querySelector("img")).toBeNull();
        expect(container.querySelector("[data-pending-image]")).not.toBeNull();
    });

    test("a completed read of an image shows one minted thumbnail at most 16rem tall", async () => {
        const { container, mints, render } = await mount(fileRead("running"));
        await render(fileRead("completed"));
        expect(mints).toEqual([
            { sessionId: "s1", resource: { kind: "file", path: "/tmp/a.png" } },
        ]);
        const img = container.querySelector("img");
        expect(img?.getAttribute("src")).toBe("http://127.0.0.1:4000/api/media/t1/file");
        // The minted 800×600 at 16rem tall, shrinking with a narrow pane instead of a fixed height.
        expect(img?.style.aspectRatio).toBe("341.3333333333333 / 256");
        expect(img?.style.height).toBe("");
        expect(container.querySelector("[data-pending-image]")).toBeNull();
    });

    test("a tool call's output images mint as tool-output resources and share a gallery", async () => {
        const item: SdkToolCallItem = {
            id: "tool-7",
            turnId: "turn-1",
            createdAt: "2026-12-18T00:00:00.000Z",
            kind: "tool_call",
            toolName: "screenshot",
            status: "completed",
            outputImages: [
                { index: 0, mimeType: "image/png", sizeBytes: 10 },
                { index: 1, mimeType: "image/jpeg", sizeBytes: 10 },
            ],
        };
        const { container, mints, viewer } = await mount(item);
        expect(mints).toEqual([
            { sessionId: "s1", resource: { kind: "tool-output", itemId: "tool-7", index: 0 } },
            { sessionId: "s1", resource: { kind: "tool-output", itemId: "tool-7", index: 1 } },
        ]);
        const images = container.querySelectorAll("img");
        expect(images).toHaveLength(2);
        act(() => {
            images[1]?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        expect(viewer).toHaveLength(1);
        expect(viewer[0]?.items).toHaveLength(2);
        expect(viewer[0]?.index).toBe(1);
    });
});
