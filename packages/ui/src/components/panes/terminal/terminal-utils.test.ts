import { afterEach, expect, it } from "bun:test";
import { Terminal } from "@xterm/xterm";
import { onTerminalInput } from "./terminal-utils";

const term = new Terminal({ allowProposedApi: true });

afterEach(() => {
    document.body.replaceChildren();
});

it("marks a key press that looks like a cursor report, but not the report", async () => {
    const element = document.createElement("div");
    document.body.appendChild(element);
    term.open(element);
    const sent: [string, boolean][] = [];
    const stop = onTerminalInput(term, (data, typed) => void sent.push([data, typed]));
    const press = (key: string, keyCode: number, shiftKey: boolean) => {
        const event = new KeyboardEvent("keydown", { key, shiftKey, bubbles: true });
        // xterm reads the old key code.
        Object.defineProperty(event, "keyCode", { value: keyCode });
        term.textarea?.dispatchEvent(event);
    };
    press("F3", 114, true);
    // The cursor in the first row, second column: the same text, but an answer.
    await new Promise<void>((resolve) => term.write("\x1b[1;2H\x1b[6n", resolve));
    press("ArrowUp", 38, false);
    stop();
    press("ArrowUp", 38, false);
    expect(sent).toEqual([
        ["\x1b[1;2R", true],
        ["\x1b[1;2R", false],
        ["\x1b[A", false],
    ]);
});
