import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { SessionMode } from "@taskflow/shared";
import { TooltipProvider } from "@/components/ui/tooltip";
import { settingsWith } from "@/lib/test-settings";
import { DefaultsSection } from "./DefaultsSection";

// @ts-expect-error react act env flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: (() => void)[] = [];
afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
});

async function flush() {
    await act(async () => {
        await Promise.resolve();
    });
}

async function mount(mode: SessionMode, onDefaultSessionMode: (value: string) => void) {
    const settings = settingsWith("monaco");
    settings.general.defaultSessionMode = mode;
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const noop = () => {};
    await act(async () => {
        root.render(
            <TooltipProvider>
                <DefaultsSection
                    settings={settings}
                    shells={[]}
                    systemShellPath={null}
                    runtimes={[]}
                    systemEditors={[]}
                    agents={[]}
                    onInternalEditor={noop}
                    onExternalEditor={noop}
                    onMarkdownWidth={noop}
                    onDefaultAgent={noop}
                    onDefaultSessionMode={onDefaultSessionMode}
                    onHideChatWorkDetails={noop}
                    onToggleFavoriteAgent={noop}
                    onDefaultShell={noop}
                    onDefaultRuntime={noop}
                />
            </TooltipProvider>,
        );
        await Promise.resolve();
    });
    cleanups.push(() => {
        act(() => root.unmount());
        container.remove();
    });
    return container;
}

test("Default Session Mode sits under Default Agent and shows the saved mode", async () => {
    const container = await mount("sdk", () => {});
    const text = container.textContent ?? "";
    const agentAt = text.indexOf("Default Agent");
    const modeAt = text.indexOf("Default Session Mode");
    expect(agentAt).toBeGreaterThanOrEqual(0);
    expect(modeAt).toBeGreaterThan(agentAt);
    // Nothing else sits between the two rows.
    expect(text.slice(agentAt, modeAt)).not.toContain("Toolbar Agents");
    const picker = container.querySelector<HTMLElement>("#default-session-mode");
    expect(picker?.textContent?.trim()).toBe("SDK (Chat)");
});

test("choosing a mode reports it", async () => {
    const changes: string[] = [];
    const container = await mount("cli", (value) => changes.push(value));
    const picker = container.querySelector<HTMLElement>("#default-session-mode");
    if (!picker) throw new Error("no picker");
    expect(picker.textContent?.trim()).toBe("CLI (Terminal)");
    act(() => {
        picker.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    await flush();
    const option = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (o) => o.textContent?.trim() === "SDK (Chat)",
    );
    if (!option) throw new Error("no SDK option");
    act(() => {
        option.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await flush();
    expect(changes).toEqual(["sdk"]);
});
