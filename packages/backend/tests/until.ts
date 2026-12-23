/** Waits for `check` to hold; fails after four seconds. */
export async function until(check: () => boolean | Promise<boolean>): Promise<void> {
    const deadline = Date.now() + 4_000;
    while (!(await check())) {
        if (Date.now() > deadline) throw new Error("Timed out waiting");
        await Bun.sleep(5);
    }
}
