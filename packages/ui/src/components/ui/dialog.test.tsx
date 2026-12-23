import { afterEach, beforeEach, expect, test } from "bun:test";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogTitle,
} from "./alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "./dialog";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(async () => {
    await act(async () => root.unmount());
    document.body.replaceChildren();
});

async function render(node: ReactNode): Promise<void> {
    await act(async () => root.render(node));
}

function bySlot(slot: string): HTMLElement {
    const el = document.querySelector<HTMLElement>(`[data-slot="${slot}"]`);
    if (!el) throw new Error(`no ${slot}`);
    return el;
}

const plainDialog = (
    <Dialog open>
        <DialogContent>
            <DialogTitle>Title</DialogTitle>
            <DialogDescription>Text</DialogDescription>
            <DialogFooter showCloseButton />
        </DialogContent>
    </Dialog>
);

const alertDialog = (
    <AlertDialog open>
        <AlertDialogContent>
            <AlertDialogTitle>Title</AlertDialogTitle>
            <AlertDialogDescription>Text</AlertDialogDescription>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction>Go</AlertDialogAction>
        </AlertDialogContent>
    </AlertDialog>
);

for (const [slot, node] of [
    ["dialog", plainDialog],
    ["alert-dialog", alertDialog],
] as const) {
    test(`${slot}: quiet surface, backdrop and text`, async () => {
        await render(node);
        const surface = [...bySlot(`${slot}-content`).classList];
        expect(surface).toEqual(
            expect.arrayContaining(["rounded-[10px]", "bg-card", "p-4", "gap-3", "dialog-shadow"]),
        );
        expect(surface.filter((name) => name.includes("zoom-in"))).toEqual([]);
        const backdrop = [...bySlot(`${slot}-overlay`).classList];
        expect(backdrop).toEqual(expect.arrayContaining(["bg-black/30", "dark:bg-black/37"]));
        expect(bySlot(`${slot}-title`).className).toContain("text-[13px]");
        expect([...bySlot(`${slot}-description`).classList]).toEqual(
            expect.arrayContaining(["text-xs", "text-ansi-comment"]),
        );
    });
}

test("alert dialog buttons are small, and Cancel is secondary", async () => {
    await render(alertDialog);
    expect(bySlot("alert-dialog-cancel").dataset).toMatchObject({
        variant: "secondary",
        size: "sm",
    });
    expect(bySlot("alert-dialog-action").dataset).toMatchObject({ variant: "default", size: "sm" });
});

test("the footer's own Close button is small and secondary", async () => {
    await render(plainDialog);
    const close = bySlot("dialog-footer").querySelector("button");
    expect(close?.dataset).toMatchObject({ variant: "secondary", size: "sm" });
});
