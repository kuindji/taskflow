import { afterEach, expect, jest, test } from "bun:test";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { Reveal } from "./Reveal";

// @ts-expect-error react act env flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: (() => void)[] = [];

afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
    jest.useRealTimers();
});

function mount(render: (open: boolean) => ReactNode) {
    jest.useFakeTimers();
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    cleanups.push(() => {
        act(() => root.unmount());
        container.remove();
    });
    const setOpen = (open: boolean) => act(() => root.render(render(open)));
    const wait = (ms: number) =>
        act(() => {
            jest.advanceTimersByTime(ms);
        });
    return { container, setOpen, wait };
}

test("closing keeps the content until it is out of view", () => {
    let closed = 0;
    const { container, setOpen, wait } = mount((open) => (
        <Reveal open={open} onClosed={() => (closed += 1)}>
            <button>Inside</button>
        </Reveal>
    ));
    setOpen(true);
    expect(container.querySelector("[inert]")).toBeNull();
    setOpen(false);
    wait(299);
    expect(container.querySelector("[inert] button")).not.toBeNull();
    expect(closed).toBe(0);
    wait(1);
    expect(container.querySelector("button")).toBeNull();
    expect(closed).toBe(1);
    wait(1000);
    expect(closed).toBe(1);
});

test("opening again stops the close", () => {
    let closed = 0;
    const { container, setOpen, wait } = mount((open) => (
        <Reveal open={open} onClosed={() => (closed += 1)}>
            <button>Inside</button>
        </Reveal>
    ));
    setOpen(true);
    setOpen(false);
    wait(100);
    setOpen(true);
    wait(1000);
    expect(container.querySelector("button")).not.toBeNull();
    expect(container.querySelector("[inert]")).toBeNull();
    expect(closed).toBe(0);
});

test("kept content keeps what was typed and can't be reached while closed", () => {
    const { container, setOpen, wait } = mount((open) => (
        <Reveal open={open} keepMounted>
            <input />
        </Reveal>
    ));
    setOpen(true);
    const input = container.querySelector("input");
    if (!input) throw new Error("no input");
    input.value = "typed";
    setOpen(false);
    wait(1000);
    expect(input.closest("[inert]")).not.toBeNull();
    setOpen(true);
    expect(container.querySelector("input")).toBe(input);
    expect(input.value).toBe("typed");
    expect(input.closest("[inert]")).toBeNull();
});
