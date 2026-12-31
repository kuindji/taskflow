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

export const startWithArrow = () =>
    document.body.querySelector<HTMLButtonElement>('button[aria-label="More options"]');

export const startWithMenu = () => [
    ...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'),
];

/** Picks what a new task starts with, from the arrow's menu when it has no button. */
export async function chooseStartWith(label: string) {
    const radio = [...document.body.querySelectorAll("label")]
        .find((el) => el.textContent === label)
        ?.querySelector<HTMLInputElement>('input[type="radio"]');
    if (radio) {
        await act(async () => radio.click());
        return;
    }
    await act(async () =>
        startWithArrow()?.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
        ),
    );
    const item = startWithMenu().find((el) => el.textContent === label);
    if (!item) throw new Error(`nothing to start with named ${label}`);
    await act(async () => item.click());
}
