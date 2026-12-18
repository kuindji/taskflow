import { afterEach, expect, test } from "bun:test";
import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { ZoomableImage, type ZoomableImageHandle } from "./ZoomableImage";

// @ts-expect-error react act env flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: (() => void)[] = [];

afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
    document.body.innerHTML = "";
});

function render(onError?: () => void) {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const ref = createRef<ZoomableImageHandle>();
    act(() => {
        root.render(
            <ZoomableImage ref={ref} src="/api/media/t1/a.png" alt="a.png" onError={onError} />,
        );
    });
    cleanups.push(() => act(() => root.unmount()));
    const region = container.querySelector<HTMLElement>('[role="region"]');
    const live = container.querySelector<HTMLElement>("[aria-live]");
    const img = container.querySelector("img");
    if (!region || !live || !img) throw new Error("not rendered");
    return { region, live, img, ref };
}

function key(el: HTMLElement, value: string) {
    act(() => {
        el.dispatchEvent(new KeyboardEvent("keydown", { key: value, bubbles: true }));
    });
}

test("click toggles between fit and 2×", () => {
    const { region, live } = render();
    expect(live.textContent).toBe("100% zoom");
    act(() => {
        region.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    });
    expect(live.textContent).toBe("200% zoom");
    act(() => {
        region.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    });
    expect(live.textContent).toBe("100% zoom");
});

test("+ = - and 0 change the zoom, clamped to fit", () => {
    const { region, live } = render();
    key(region, "+");
    expect(live.textContent).toBe("150% zoom");
    key(region, "=");
    expect(live.textContent).toBe("225% zoom");
    key(region, "-");
    expect(live.textContent).toBe("150% zoom");
    key(region, "0");
    expect(live.textContent).toBe("100% zoom");
    key(region, "-");
    expect(live.textContent).toBe("100% zoom");
});

test("pan does nothing at fit", () => {
    const { ref } = render();
    expect(ref.current?.pan(40, 0)).toBe(false);
});

test("a failed load calls onError", () => {
    let failed = 0;
    const { img } = render(() => {
        failed += 1;
    });
    act(() => {
        img.dispatchEvent(new Event("error"));
    });
    expect(failed).toBeGreaterThan(0);
});

test("zooming out keeps the anchor from the scroll offsets read before the resize", () => {
    const { region, live } = render();
    key(region, "+");
    key(region, "+");
    expect(live.textContent).toBe("225% zoom");
    // happy-dom has no layout: a scroll position clamped to what the current zoom can scroll,
    // as a browser clamps it once the smaller image is laid out.
    const maxScroll = () => (live.textContent === "225% zoom" ? 1000 : 500);
    const writes: number[] = [];
    let left = 0;
    Object.defineProperty(region, "scrollLeft", {
        configurable: true,
        get: () => Math.min(left, maxScroll()),
        set: (value: number) => {
            left = value;
            writes.push(value);
        },
    });
    region.scrollLeft = 900;
    writes.length = 0;
    key(region, "-");
    expect(live.textContent).toBe("150% zoom");
    // Anchor at the viewport's (0, 0) corner: content x 900 / 2.25 = 400, at 1.5× 600.
    expect(writes).toEqual([600]);
});
