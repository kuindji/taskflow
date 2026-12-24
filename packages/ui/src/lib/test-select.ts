import { act } from "react";

async function flush(): Promise<void> {
    await act(async () => {
        await Promise.resolve();
    });
}

function press(target: HTMLElement, key: string): void {
    act(() => {
        target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
}

/** Opens a select with the keyboard and picks the option with this text. */
export async function chooseOption(trigger: HTMLElement, label: string): Promise<void> {
    press(trigger, "ArrowDown");
    await flush();
    const option = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (o) => o.textContent?.trim() === label,
    );
    if (!option) throw new Error(`no option ${label}`);
    press(option, "Enter");
    await flush();
}

export function sessionModePicker(): HTMLElement | null {
    return document.body.querySelector<HTMLElement>('[aria-label="Session Mode"]');
}
