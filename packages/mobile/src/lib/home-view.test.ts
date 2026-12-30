import { expect, spyOn, test } from "bun:test";

import { createHomeView, type HomeView } from "./home-view";

function setup() {
    const stored = Promise.withResolvers<HomeView>();
    const saved: HomeView[] = [];
    const view = createHomeView({
        load: () => stored.promise,
        save: (next) => {
            saved.push(next);
            return Promise.resolve();
        },
    });
    return { view, saved, answer: stored.resolve, fail: stored.reject };
}

test("nothing until the stored view has loaded", async () => {
    const { view, answer } = setup();
    const load = view.load();
    expect(view.get()).toBeNull();
    let changes = 0;
    view.subscribe(() => (changes += 1));
    answer("chats");
    await load;
    expect(view.get()).toBe("chats");
    expect(changes).toBe(1);
});

test("a failed read means the projects", async () => {
    const { view, fail } = setup();
    const load = view.load();
    fail(new Error("no storage"));
    await load;
    expect(view.get()).toBe("projects");
});

test("a choice made while it loads wins, and is saved", async () => {
    const { view, saved, answer } = setup();
    const load = view.load();
    view.set("chats");
    answer("projects");
    await load;
    expect(view.get()).toBe("chats");
    expect(saved).toEqual(["chats"]);
});

test("a choice that can't be saved still applies", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const view = createHomeView({
        load: async () => "projects",
        save: () => Promise.reject(new Error("full")),
    });
    await view.load();
    view.set("chats");
    await Promise.resolve();
    expect(view.get()).toBe("chats");
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
});
