import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SdkComposer } from "./SdkComposer";

// @ts-expect-error react act env flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;

afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
});

function pressEscape(textarea: HTMLTextAreaElement, init: KeyboardEventInit = {}) {
    act(() => {
        textarea.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true, ...init }),
        );
    });
}

describe("SdkComposer Escape interrupt", () => {
    test("Escape soft-interrupts once and never escalates to Force Stop", async () => {
        const calls: Array<boolean | undefined> = [];
        const container = document.createElement("div");
        document.body.appendChild(container);
        root = createRoot(container);
        act(() => {
            root?.render(
                <SdkComposer
                    isRunning
                    activeTurnId="turn-1"
                    forceStopDelayMs={10}
                    interruptOnEscape
                    onSendPrompt={() => {}}
                    onInterrupt={(force) => {
                        calls.push(force);
                    }}
                />,
            );
        });
        const textarea = container.querySelector("textarea");
        if (!textarea) throw new Error("no textarea");

        pressEscape(textarea, { isComposing: true });
        expect(calls).toEqual([]);

        pressEscape(textarea);
        expect(calls).toEqual([false]);

        pressEscape(textarea, { repeat: true });
        await act(async () => {
            await Bun.sleep(30);
        });
        // Force Stop is offered now, but only its button may use it.
        expect(container.textContent).toContain("Force Stop");
        pressEscape(textarea);
        expect(calls).toEqual([false]);
    });
});

describe("SdkComposer session options", () => {
    function renderComposer(permissionMode: string) {
        const patches: unknown[] = [];
        const container = document.createElement("div");
        document.body.appendChild(container);
        root = createRoot(container);
        act(() => {
            root?.render(
                <SdkComposer
                    isRunning={false}
                    config={{ model: "opus", permissionMode }}
                    configOptions={{
                        permissionModes: [
                            { value: "default", label: "Default" },
                            { value: "plan", label: "Plan" },
                        ],
                    }}
                    onSendPrompt={() => {}}
                    onInterrupt={() => {}}
                    onSetConfig={(patch) => {
                        patches.push(patch);
                    }}
                />,
            );
        });
        const button = container.querySelector<HTMLButtonElement>(
            "button[aria-label^='Session options']",
        );
        if (!button) throw new Error("no session options button");
        return { button, patches };
    }

    test("options stay behind one button until it is opened", async () => {
        const { button, patches } = renderComposer("default");
        expect(document.querySelector("select")).toBeNull();
        expect(button.textContent).not.toContain("Default");
        expect(button.getAttribute("aria-label")).toBe("Session options (permissions: Default)");

        await act(async () => {
            button.click();
            await Promise.resolve();
        });
        const permission = document.querySelector<HTMLSelectElement>(
            "select[aria-label='Permission mode']",
        );
        expect(document.querySelector("select[aria-label='Model']")).not.toBeNull();
        if (!permission) throw new Error("no permission select");
        act(() => {
            permission.value = "plan";
            permission.dispatchEvent(new Event("change", { bubbles: true }));
        });
        expect(patches).toEqual([{ permissionMode: "plan" }]);
    });

    test("Plan mode shows on the closed button", () => {
        const { button } = renderComposer("plan");
        expect(button.textContent).toContain("Plan");
    });
});
