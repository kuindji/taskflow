import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { UiErrorDetails, UiErrorOutcome } from "@taskflow/shared";
import { useRestartStore } from "@/stores/restart-store";
import { CrashReportDialog } from "./CrashReportDialog";
import { ErrorBoundary } from "./ErrorBoundary";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root;
let reported: UiErrorDetails[];
let outcome: UiErrorOutcome | null;
let taken: string | null;
let broken: boolean;
const consoleError = console.error;

beforeEach(() => {
    reported = [];
    outcome = { report: "the full report", reloading: false };
    taken = null;
    broken = true;
    // React logs every caught error.
    console.error = () => {};
    Object.assign(window, {
        taskflow: {
            reportUiError: (details: UiErrorDetails) => {
                reported.push(details);
                return Promise.resolve(outcome);
            },
            takeUiCrashReport: () => Promise.resolve(taken),
        },
    });
    const container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(async () => {
    await act(async () => root.unmount());
    console.error = consoleError;
    Reflect.deleteProperty(window, "taskflow");
    document.body.replaceChildren();
});

function Pane() {
    if (broken) throw new Error("boom");
    return <p>fine</p>;
}

const button = (label: string) =>
    [...document.querySelectorAll("button")].find((b) => b.textContent === label);

test("a crashed pane is logged, can be copied and retried", async () => {
    await act(async () =>
        root.render(
            <ErrorBoundary fallbackLabel="Terminal">
                <Pane />
            </ErrorBoundary>,
        ),
    );
    expect(reported).toHaveLength(1);
    expect(reported[0]).toMatchObject({ where: "Terminal", message: "boom", fatal: false });
    expect(reported[0]?.componentStack).toContain("Pane");
    expect(button("Copy Report")).toBeDefined();

    broken = false;
    await act(async () => button("Retry")?.click());
    expect(document.body.textContent).toBe("fine");
});

test("a crashed page says that it reloads, or offers it", async () => {
    outcome = { report: "r", reloading: true };
    const page = () => (
        <ErrorBoundary fallbackLabel="Taskflow" wholePage>
            <Pane />
        </ErrorBoundary>
    );
    await act(async () => root.render(page()));
    expect(reported[0]?.fatal).toBe(true);
    expect(document.body.textContent).toContain("Reloading…");
    expect(button("Reload")).toBeUndefined();

    outcome = null;
    await act(async () => root.render(null));
    await act(async () => root.render(page()));
    expect(button("Reload")).toBeDefined();
    expect(button("Copy Report")).toBeDefined();
});

test("after a crash the reloaded page shows the report; otherwise nothing", async () => {
    await act(async () => root.render(<CrashReportDialog />));
    expect(document.querySelector("[role=dialog]")).toBeNull();

    taken = "renderer gone (oom)";
    await act(async () => root.render(null));
    await act(async () => root.render(<CrashReportDialog />));
    expect(document.querySelector("[role=dialog]")?.textContent).toContain("renderer gone (oom)");
});

test("the report waits until a restart no longer covers the page", async () => {
    taken = "renderer gone (oom)";
    useRestartStore.setState({ frozen: true });
    await act(async () => root.render(<CrashReportDialog />));
    expect(document.querySelector("[role=dialog]")).toBeNull();
    await act(async () => useRestartStore.setState({ frozen: false }));
    expect(document.querySelector("[role=dialog]")).not.toBeNull();
});
