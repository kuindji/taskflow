import { afterEach, expect, mock, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Schedule } from "@taskflow/shared";
import type { Scoped } from "@/lib/backend-scope";
import { setPrimary } from "@/lib/connection-registry";
import { useScheduleStore } from "@/stores/schedule-store";
import { useFlowStore } from "@/stores/flow-store";
import { useUIStore } from "@/stores/ui-store";

// ScheduleForm uses ExpandableTextarea, whose editor dialog loads monaco at
// import time (see NewTaskDialog.prefill.test.tsx).
await mock.module("@/components/ui/monaco-editor-dialog", () => ({
    MonacoEditorDialog: () => null,
}));

const { ScheduleManagementDialog } = await import("./ScheduleManagementDialog");

// @ts-expect-error react act env flag, no upstream type for this global
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

const disabled: Schedule = {
    id: "s1",
    projectId: "p1",
    name: "Nightly",
    prompt: "run it",
    expression: "rate(30 minutes)",
    expressionType: "rate",
    enabled: false,
    timeout: 30,
    lastRunAt: null,
    lastError: null,
    nextRunAt: null,
    runningSessionId: null,
    createdAt: "",
    updatedAt: "",
};

function setupDialog(overrides?: {
    triggerSchedule?: () => Promise<void>;
    updateSchedule?: () => Promise<Scoped<Schedule>>;
}) {
    setPrimary("b1");
    const scheduleState = useScheduleStore.getState();
    const { fetchActions } = useFlowStore.getState();
    cleanups.push(() => {
        useScheduleStore.setState(scheduleState, true);
        useFlowStore.setState({ fetchActions });
    });
    useScheduleStore.setState({
        schedules: [{ ...disabled, backendId: "b1" }],
        fetchSchedules: () => Promise.resolve(),
        triggerSchedule:
            overrides?.triggerSchedule ??
            (() => Promise.reject(new Error("Schedule is already running"))),
        ...(overrides?.updateSchedule ? { updateSchedule: overrides.updateSchedule } : {}),
    });
    useFlowStore.setState({ fetchActions: () => Promise.resolve() });
    useUIStore.setState({ scheduleManagementOpen: true });

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    cleanups.push(() => {
        act(() => root.unmount());
        container.remove();
        useUIStore.setState({ scheduleManagementOpen: false });
    });
    return { container, root };
}

test("Run now on a disabled schedule opens the custom dropdown menu and shows the backend's refusal", async () => {
    const { root } = setupDialog();
    await act(async () => {
        root.render(<ScheduleManagementDialog />);
        await Bun.sleep(10);
    });

    const menuTrigger = document.querySelector<HTMLButtonElement>("button[title='Actions']");
    if (!menuTrigger) throw new Error("no actions menu");

    // Open Radix DropdownMenu via keyboard Enter (works identically to pointerDown in happy-dom).
    await act(async () => {
        menuTrigger.focus();
        menuTrigger.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
        );
        await Bun.sleep(10);
    });

    const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    const runNow = items.find((item) => item.textContent?.includes("Run now"));
    expect(runNow).toBeDefined();

    await act(async () => {
        runNow?.click();
        await Bun.sleep(10);
    });

    expect(document.querySelector("[role='alert']")?.textContent).toContain(
        'Run now failed for "Nightly": Schedule is already running',
    );
});

test("schedule row selection, switch, and Actions are independent sibling controls", async () => {
    let toggled = 0;
    const { root } = setupDialog({
        updateSchedule: () => {
            toggled += 1;
            return Promise.resolve({ ...disabled, backendId: "b1", enabled: true });
        },
    });
    await act(async () => {
        root.render(<ScheduleManagementDialog />);
        await Bun.sleep(10);
    });

    const switchEl = document.querySelector<HTMLButtonElement>('button[role="switch"]');
    const actionsBtn = document.querySelector<HTMLButtonElement>("button[title='Actions']");
    const rowSelectBtn = [...document.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
        btn.textContent?.includes("Nightly"),
    );

    expect(switchEl).not.toBeNull();
    expect(actionsBtn).not.toBeNull();
    expect(rowSelectBtn).not.toBeNull();
    // No nested buttons: row selection button does not contain switch or actions.
    expect(rowSelectBtn?.contains(switchEl ?? null)).toBe(false);
    expect(rowSelectBtn?.contains(actionsBtn ?? null)).toBe(false);

    // Toggling switch does not select the schedule form.
    await act(async () => {
        switchEl?.click();
        await Bun.sleep(10);
    });
    expect(toggled).toBe(1);
    expect(document.body.textContent).toContain("Select a schedule");

    // Clicking the row selection button opens the schedule form.
    await act(async () => {
        rowSelectBtn?.click();
        await Bun.sleep(10);
    });
    expect(document.body.textContent).not.toContain("Select a schedule");
});
