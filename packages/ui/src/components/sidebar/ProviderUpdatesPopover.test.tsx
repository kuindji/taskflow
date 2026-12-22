import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import type { AgentType, ProviderStatus } from "@taskflow/shared";
import type { Scoped } from "@/lib/backend-scope";
import { useBackendStore } from "@/stores/backend-store";
import type { MachineState } from "@/stores/backend-store";
import { useProviderUpdateStore } from "@/stores/provider-update-store";
import { ProviderUpdatesButton } from "./ProviderUpdatesPopover";
import { SidebarToolbar } from "./SidebarToolbar";

// @ts-expect-error react act env flag, no upstream type for this global
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

type Row = Scoped<ProviderStatus>;

const original = useProviderUpdateStore.getState();
const cleanups: (() => void)[] = [];
/** Every update sent, as `backend:agent:confirmed sessions`. */
let sent: string[] = [];
let fetched: [string, boolean | undefined][] = [];
/** What the next updates of an agent answer; `null` when not listed. */
let answers: Partial<Record<AgentType, { confirm: number }[]>> = {};

beforeEach(() => {
    sent = [];
    fetched = [];
    answers = {};
    act(() => {
        useBackendStore.setState({ machines: [machine("local", "MacBook")], primaryId: "local" });
        useProviderUpdateStore.setState({
            fetchProviderUpdates: async (id, recheck) => void fetched.push([id, recheck]),
            updateProvider: async ({ backendId, type }, confirmed) => {
                sent.push(`${backendId}:${type}:${confirmed}`);
                return answers[type]?.shift() ?? null;
            },
        });
    });
});

afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) cleanup();
    // Or a timer of this test moves the focus in the next one, which closes its popover.
    await settleFocus();
    act(() => {
        useProviderUpdateStore.setState(original, true);
        useBackendStore.setState({ machines: [], primaryId: null });
    });
});

function machine(
    id: string,
    displayName: string,
    state: MachineState["state"] = "attached",
): MachineState {
    return {
        id,
        displayName,
        host: `${id}.lan`,
        instanceId: "main",
        state,
        isLocal: id === "local",
        keepAttached: true,
    };
}

function row(type: AgentType, changes: Partial<Row> = {}): Row {
    return {
        type,
        installed: "2.0.29",
        latest: "2.6.6",
        availability: "available",
        liveSessions: 0,
        backendId: "local",
        ...changes,
    };
}

function setRows(...providers: Row[]): void {
    act(() => useProviderUpdateStore.setState({ providers }));
}

function setMachines(...machines: MachineState[]): void {
    act(() => useBackendStore.setState({ machines }));
}

async function render(element: ReactElement): Promise<HTMLElement> {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => root.render(element));
    cleanups.push(() => {
        act(() => root.unmount());
        container.remove();
    });
    return container;
}

function icon(): HTMLButtonElement | null {
    return document.querySelector('button[aria-label="Provider updates"]');
}

function popover(): HTMLElement | null {
    return document.querySelector('[data-slot="popover-content"]');
}

function dialog(): HTMLElement | null {
    return document.querySelector('[role="alertdialog"]');
}

function rowTexts(): string[] {
    return [...document.querySelectorAll("[data-provider-row]")].map((el) => el.textContent ?? "");
}

function headings(): string[] {
    return [...document.querySelectorAll("[data-provider-machine]")].map(
        (el) => el.textContent ?? "",
    );
}

function buttons(within: Element | null, text: string): HTMLButtonElement[] {
    return [...(within?.querySelectorAll("button") ?? [])].filter((b) => b.textContent === text);
}

async function click(button: HTMLButtonElement | null | undefined): Promise<void> {
    if (!button) throw new Error("no button to click");
    await act(async () => button.click());
}

/** Radix gives the focus back in a timer after a dialog is gone. */
async function settleFocus(): Promise<void> {
    await act(async () => {
        await Bun.sleep(5);
    });
}

/** Renders the button with these rows and opens its popover. */
async function open(...rows: Row[]): Promise<void> {
    setRows(...rows);
    await render(<ProviderUpdatesButton />);
    await click(icon());
}

describe("ProviderUpdatesButton", () => {
    test("shows nothing when every CLI is current, unknown or blocked", async () => {
        setRows(
            row("claude", { availability: "current" }),
            row("codex", { availability: "unknown" }),
            row("pi", { availability: "blocked", blockedReason: "Needs Node 22.19" }),
        );
        await render(<ProviderUpdatesButton />);

        expect(icon()).toBeNull();
    });

    test("counts the rows that can start, across machines", async () => {
        setMachines(machine("local", "MacBook"), machine("mini", "Mac mini"));
        setRows(
            row("opencode"),
            row("codex", { availability: "current", backendId: "mini" }),
            row("pi", { availability: "blocked", backendId: "mini" }),
        );
        await render(<ProviderUpdatesButton />);
        expect(icon()?.textContent).toBe("1");

        setRows(row("opencode"), row("claude", { backendId: "mini" }));
        expect(icon()?.textContent).toBe("2");
    });

    test("spins without a badge while the only update runs", async () => {
        setRows(row("opencode", { run: { state: "updating" } }));
        await render(<ProviderUpdatesButton />);

        expect(icon()?.textContent).toBe("");
        expect(icon()?.querySelector(".animate-spin")).not.toBeNull();

        setRows(row("opencode"));
        expect(icon()?.querySelector(".animate-spin")).toBeNull();
    });

    test("is the first button of the toolbar", async () => {
        setRows(row("opencode"));
        const noop = () => {};
        const container = await render(
            <SidebarToolbar
                onFlows={noop}
                onSchedules={noop}
                onAppearance={noop}
                onSettings={noop}
            />,
        );

        const labels = [...container.querySelectorAll("button")].map((b) =>
            b.getAttribute("aria-label"),
        );
        expect(labels).toEqual([
            "Provider updates",
            "Actions and Flows",
            "Schedules",
            "Limits",
            "Appearance",
            "Settings",
        ]);
    });

    test("leaves out a machine that is offline", async () => {
        setMachines(machine("local", "MacBook"), machine("mini", "Mac mini"));
        await open(row("opencode"), row("claude", { backendId: "mini" }));
        expect(rowTexts()).toHaveLength(2);

        setMachines(machine("local", "MacBook"), machine("mini", "Mac mini", "offline"));

        expect(rowTexts()).toHaveLength(1);
        expect(icon()?.textContent).toBe("1");
    });
});

describe("the provider updates list", () => {
    test("opening it asks every live machine for a check", async () => {
        setMachines(
            machine("local", "MacBook"),
            machine("mini", "Mac mini"),
            machine("old", "Old Mac", "offline"),
        );
        await open(row("opencode"));

        expect(fetched).toEqual([
            ["local", true],
            ["mini", true],
        ]);
    });

    test("stays open when the last row finishes, and hides the result once closed", async () => {
        await open(row("opencode", { run: { state: "updating" } }));
        const updated = row("opencode", {
            installed: "2.6.6",
            availability: "current",
            run: { state: "updated", version: "2.6.6" },
        });
        setRows(updated);

        expect(rowTexts()).toEqual(["OpenCodeUpdated to 2.6.6"]);
        await click(icon());
        expect(popover()).toBeNull();
        expect(icon()).toBeNull();

        setRows(updated, row("codex"));
        await click(icon());
        expect(rowTexts()).toEqual(["Codex2.0.29 → 2.6.6Update"]);
    });

    test("a later update to the same version is shown again", async () => {
        const updated = row("opencode", {
            availability: "current",
            run: { state: "updated", version: "2.6.6" },
        });
        await open(row("codex"), updated);
        await click(icon());
        setRows(row("codex"), row("opencode", { run: { state: "updating" } }));
        setRows(row("codex"), updated);
        await click(icon());

        expect(rowTexts()).toContain("OpenCodeUpdated to 2.6.6");
    });

    test("a result that came while it was closed is still shown", async () => {
        setRows(
            row("codex"),
            row("opencode", {
                availability: "current",
                run: { state: "updated", version: "2.6.6" },
            }),
        );
        await render(<ProviderUpdatesButton />);
        await click(icon());

        expect(rowTexts()).toContain("OpenCodeUpdated to 2.6.6");
    });

    test("says so when there is nothing left to show", async () => {
        await open(row("opencode"));
        setRows(row("opencode", { availability: "current" }));

        expect(rowTexts()).toEqual([]);
        expect(popover()?.textContent).toContain("No updates available");
        expect(buttons(popover(), "Update all")[0]?.disabled).toBe(true);
    });

    const cases: [string, Partial<Row>, string][] = [
        ["available", {}, "OpenCode2.0.29 → 2.6.6Update"],
        [
            "blocked",
            { availability: "blocked", blockedReason: "Needs Node 22.19 or newer" },
            "OpenCode2.0.29 → 2.6.6Needs Node 22.19 or newer",
        ],
        ["waiting", { run: { state: "waiting" } }, "OpenCodeWaiting…"],
        [
            "updating with unknown versions",
            { installed: "", latest: null, availability: "unknown", run: { state: "updating" } },
            "OpenCodeUpdating…",
        ],
        [
            "updated",
            { availability: "current", run: { state: "updated", version: "2.6.6" } },
            "OpenCodeUpdated to 2.6.6",
        ],
        [
            "confirm",
            { run: { state: "confirm" }, liveSessions: 1 },
            "OpenCode2.0.29 → 2.6.6UpdateMore sessions started. Confirm to update.1 session running",
        ],
        [
            "failed",
            { run: { state: "failed", message: "disk full" }, liveSessions: 2 },
            "OpenCode2.0.29 → 2.6.6RetryUpdate failed: disk full2 sessions running",
        ],
        [
            "failed and no longer available",
            {
                availability: "current",
                latest: "2.0.29",
                run: { state: "failed", message: "disk full" },
            },
            "OpenCode2.0.29Update failed: disk full",
        ],
        [
            "failed and blocked since",
            {
                availability: "blocked",
                blockedReason: "Needs Node 22.19 or newer",
                run: { state: "failed", message: "disk full" },
            },
            "OpenCode2.0.29 → 2.6.6Needs Node 22.19 or newerUpdate failed: disk full",
        ],
        [
            "waiting to be confirmed and blocked since",
            {
                availability: "blocked",
                blockedReason: "Needs Node 22.19 or newer",
                run: { state: "confirm" },
            },
            "OpenCode2.0.29 → 2.6.6Needs Node 22.19 or newer",
        ],
        [
            "failed with no CLI left",
            {
                installed: "",
                latest: null,
                availability: "unknown",
                run: { state: "failed", message: "gone" },
            },
            "OpenCodeUpdate failed: gone",
        ],
    ];
    for (const [name, changes, text] of cases) {
        test(`shows a row that is ${name}`, async () => {
            // Codex keeps the icon there, so the list can be opened in every state.
            await open(row("codex"), row("opencode", changes));

            expect(rowTexts()[1]).toBe(text);
        });
    }

    test("counts a failed row only while it can be retried", async () => {
        const failed = row("opencode", { run: { state: "failed", message: "disk full" } });
        await open(row("codex"), failed);
        expect(icon()?.textContent).toBe("2");

        setRows(row("codex"), { ...failed, availability: "current" });
        expect(icon()?.textContent).toBe("1");
    });

    test("names machines only when several are live, this one first", async () => {
        await open(row("opencode"), row("claude", { backendId: "mini" }));
        expect(headings()).toEqual([]);

        setMachines(machine("mini", "Mac mini"), machine("local", "MacBook"));

        expect(headings()).toEqual(["MacBook", "Mac mini"]);
        expect(rowTexts()[0]).toContain("OpenCode");
    });
});

describe("starting updates", () => {
    test("an update without sessions starts at once", async () => {
        await open(row("opencode"));
        await click(buttons(popover(), "Update")[0]);

        expect(dialog()).toBeNull();
        expect(sent).toEqual(["local:opencode:0"]);
    });

    test("running sessions are asked about first, and Cancel sends nothing", async () => {
        await open(row("opencode", { liveSessions: 2 }));
        await click(buttons(popover(), "Update")[0]);
        expect(dialog()?.textContent).toContain("Update OpenCode?");
        expect(dialog()?.textContent).toContain(
            "2 OpenCode sessions are running. Updating replaces files they may be using.",
        );
        expect(sent).toEqual([]);

        await click(buttons(dialog(), "Cancel")[0]);
        expect(dialog()).toBeNull();
        expect(popover()).not.toBeNull();
        expect(sent).toEqual([]);

        await click(buttons(popover(), "Update")[0]);
        await click(buttons(dialog(), "Update")[0]);
        expect(dialog()).toBeNull();
        expect(sent).toEqual(["local:opencode:2"]);
    });

    test("Update all asks once and sends every row that can start with its count", async () => {
        setMachines(machine("local", "MacBook"), machine("mini", "Mac mini"));
        await open(
            row("opencode", { liveSessions: 2 }),
            row("codex"),
            row("pi", { availability: "blocked", liveSessions: 4 }),
            row("claude", { backendId: "mini", liveSessions: 1 }),
            row("kimi", { backendId: "mini", run: { state: "waiting" } }),
        );
        await click(buttons(popover(), "Update all")[0]);

        expect(dialog()?.textContent).toContain("Update all providers?");
        expect([...(dialog()?.querySelectorAll("li") ?? [])].map((el) => el.textContent)).toEqual([
            "MacBook · OpenCode: 2 sessions running",
            "Mac mini · Claude: 1 session running",
        ]);
        expect(sent).toEqual([]);

        await click(buttons(dialog(), "Update")[0]);
        expect(sent).toEqual(["local:opencode:2", "local:codex:0", "mini:claude:1"]);
        expect(dialog()).toBeNull();
    });

    test("Update all without sessions asks nothing", async () => {
        await open(row("opencode"), row("codex"));
        await click(buttons(popover(), "Update all")[0]);

        expect(dialog()).toBeNull();
        expect(sent).toEqual(["local:opencode:0", "local:codex:0"]);
    });

    test("an update the backend wants confirmed again opens the dialog with the new count", async () => {
        answers = { opencode: [{ confirm: 3 }] };
        await open(row("opencode", { liveSessions: 2 }));
        await click(buttons(popover(), "Update")[0]);
        await click(buttons(dialog(), "Update")[0]);

        expect(dialog()?.textContent).toContain("3 OpenCode sessions are running.");
        await click(buttons(dialog(), "Update")[0]);

        expect(sent).toEqual(["local:opencode:2", "local:opencode:3"]);
        expect(dialog()).toBeNull();
    });

    test("a second question waits for the first one", async () => {
        answers = { opencode: [{ confirm: 3 }], codex: [{ confirm: 1 }] };
        await open(row("opencode"), row("codex"));
        await click(buttons(popover(), "Update")[0]);
        expect(dialog()?.textContent).toContain("Update OpenCode?");
        // The rows are behind the dialog, but an answer can still arrive.
        await click(buttons(popover(), "Update")[1]);
        expect(dialog()?.textContent).toContain("Update OpenCode?");

        await click(buttons(dialog(), "Cancel")[0]);
        expect(dialog()?.textContent).toContain("1 Codex session is running.");
        await click(buttons(dialog(), "Update")[0]);

        expect(sent).toEqual(["local:opencode:0", "local:codex:0", "local:codex:1"]);
    });

    test("a double click asks once", async () => {
        answers = { opencode: [{ confirm: 3 }, { confirm: 3 }] };
        await open(row("opencode"));
        const update = buttons(popover(), "Update")[0];
        await act(async () => {
            update?.click();
            update?.click();
        });
        expect(sent).toHaveLength(2);
        await click(buttons(dialog(), "Cancel")[0]);

        expect(dialog()).toBeNull();
    });

    test("cancelling a late question gives the focus back to where the user is", async () => {
        const answer = Promise.withResolvers<{ confirm: number }>();
        useProviderUpdateStore.setState({ updateProvider: () => answer.promise });
        const input = document.createElement("input");
        document.body.appendChild(input);
        cleanups.push(() => input.remove());
        await open(row("opencode"));
        const update = buttons(popover(), "Update")[0];
        act(() => update?.focus());
        await click(update);
        await click(icon());
        await settleFocus();
        act(() => input.focus());
        await act(async () => answer.resolve({ confirm: 2 }));
        await click(buttons(dialog(), "Cancel")[0]);
        await settleFocus();

        expect(document.activeElement).toBe(input);
    });

    test("the next question starts on Cancel, not on the button just pressed", async () => {
        answers = { opencode: [{ confirm: 3 }], codex: [{ confirm: 1 }] };
        await open(row("opencode"), row("codex"));
        await click(buttons(popover(), "Update")[0]);
        await click(buttons(popover(), "Update")[1]);
        const update = buttons(dialog(), "Update")[0];
        act(() => update?.focus());
        await click(update);
        await settleFocus();

        expect(dialog()?.textContent).toContain("Update Codex?");
        expect(document.activeElement).toBe(buttons(dialog(), "Cancel")[0] ?? null);
    });

    test("Cancel gives the focus back to the button that asked", async () => {
        await open(row("codex"), row("opencode", { liveSessions: 2 }));
        const update = buttons(popover(), "Update")[1];
        act(() => update?.focus());
        await click(update);
        await settleFocus();
        expect(dialog()?.contains(document.activeElement)).toBe(true);

        await click(buttons(dialog(), "Cancel")[0]);
        await settleFocus();

        expect(popover()).not.toBeNull();
        expect(document.activeElement).toBe(update ?? null);
    });

    test("Cancel focuses the list when the button that asked is disabled by then", async () => {
        await open(row("opencode", { liveSessions: 2 }));
        const updateAll = buttons(popover(), "Update all")[0];
        act(() => updateAll?.focus());
        await click(updateAll);
        // Another window started it meanwhile.
        setRows(row("opencode", { liveSessions: 2, run: { state: "updating" } }));
        await click(buttons(dialog(), "Cancel")[0]);
        await settleFocus();

        expect(updateAll?.disabled).toBe(true);
        expect(document.activeElement).toBe(popover());
    });

    test("nothing is asked once the only machine with sessions is offline", async () => {
        setMachines(machine("local", "MacBook"), machine("mini", "Mac mini"));
        await open(row("codex"), row("opencode", { backendId: "mini", liveSessions: 2 }));
        await click(buttons(popover(), "Update all")[0]);
        expect(dialog()).not.toBeNull();

        setMachines(machine("local", "MacBook"), machine("mini", "Mac mini", "offline"));

        expect(dialog()).toBeNull();
        expect(sent).toEqual([]);
    });

    test("a machine that goes offline is no longer asked about", async () => {
        const both = [machine("local", "MacBook"), machine("mini", "Mac mini")];
        const offline = [machine("local", "MacBook"), machine("mini", "Mac mini", "offline")];
        setMachines(...both);
        await open(
            row("opencode", { liveSessions: 2 }),
            row("claude", { backendId: "mini", liveSessions: 1 }),
        );
        await click(buttons(popover(), "Update all")[0]);
        setMachines(...offline);

        expect(dialog()?.textContent).toContain("2 OpenCode sessions are running.");
        await click(buttons(dialog(), "Update")[0]);
        expect(sent).toEqual(["local:opencode:2"]);

        setMachines(...both);
        await click(buttons(popover(), "Update")[1]);
        expect(dialog()?.textContent).toContain("Update Claude?");
        setMachines(...offline);
        expect(dialog()).toBeNull();
        // Coming back must not bring up a question from before.
        setMachines(...both);
        expect(dialog()).toBeNull();
    });
});
