import { afterEach, expect, test } from "bun:test";
import type { OpenAtLoginState } from "@taskflow/shared";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "@/components/ui/tooltip";
import { OpenAtLoginRow } from "./OpenAtLoginRow";
// @ts-expect-error react act env flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const original = window.taskflow;
const cleanups: (() => void)[] = [];
afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
    window.taskflow = original;
});

async function mount(
    state: OpenAtLoginState | null,
    setOpenAtLogin: (enabled: boolean) => Promise<OpenAtLoginState | null> = async () => null,
) {
    window.taskflow = { getOpenAtLogin: async () => state, setOpenAtLogin } as NonNullable<
        Window["taskflow"]
    >;
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
        root.render(
            <TooltipProvider>
                <OpenAtLoginRow />
            </TooltipProvider>,
        );
        await Promise.resolve();
    });
    cleanups.push(() => {
        act(() => root.unmount());
        container.remove();
    });
    const toggle = () => container.querySelector<HTMLElement>('[role="switch"]');
    return {
        container,
        toggle,
        click: () =>
            act(async () => {
                toggle()?.click();
                await Promise.resolve();
            }),
    };
}

test("is not offered where the app can't be opened at login", async () => {
    expect((await mount(null)).container.textContent).toBe("");
});

test("shows what the system answered, not what was asked for", async () => {
    const asked: boolean[] = [];
    const { container, toggle, click } = await mount("off", async (enabled) => {
        asked.push(enabled);
        return "needs-approval";
    });
    expect(toggle()?.getAttribute("aria-checked")).toBe("false");
    await click();
    expect(asked).toEqual([true]);
    expect(toggle()?.getAttribute("aria-checked")).toBe("true");
    expect(container.textContent).toContain("Login Items");
});

test("a refused change says so and leaves the switch as it was", async () => {
    const { container, toggle, click } = await mount("off", async () => "off");
    await click();
    expect(toggle()?.getAttribute("aria-checked")).toBe("false");
    expect(container.textContent).toContain("didn't accept");
});
