import { afterEach, expect, mock, spyOn, test } from "bun:test";

const KEY = "taskflow.sidebarView";
let copies = 0;

/** The store as a fresh start of the app would build it. */
async function freshStore() {
    copies += 1;
    const copy = (await import(`./ui-store?copy=${copies}`)) as typeof import("./ui-store");
    return copy.useUIStore;
}

afterEach(() => localStorage.removeItem(KEY));

test("the projects are listed until the chats are chosen, and the choice is kept", async () => {
    const first = await freshStore();
    expect(first.getState().sidebarView).toBe("projects");
    first.getState().setSidebarView("chats");
    expect(first.getState().sidebarView).toBe("chats");
    expect((await freshStore()).getState().sidebarView).toBe("chats");
});

test("an unknown stored view is the projects", async () => {
    localStorage.setItem(KEY, "timeline");
    expect((await freshStore()).getState().sidebarView).toBe("projects");
});

test("the switch works while nothing can be stored", async () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    if (!original) throw new Error("no localStorage");
    const read = mock((): Storage => {
        throw new Error("storage is off");
    });
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    Object.defineProperty(globalThis, "localStorage", { configurable: true, get: read });
    try {
        const store = await freshStore();
        expect(store.getState().sidebarView).toBe("projects");
        store.getState().setSidebarView("chats");
        expect(store.getState().sidebarView).toBe("chats");
        expect(read).toHaveBeenCalledTimes(2);
        expect(warn).toHaveBeenCalledTimes(1);
    } finally {
        Object.defineProperty(globalThis, "localStorage", original);
        warn.mockRestore();
    }
});
