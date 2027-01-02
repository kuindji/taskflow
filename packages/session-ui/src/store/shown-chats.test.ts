import { describe, expect, test } from "bun:test";
import { createShownChats } from "./shown-chats";

describe("createShownChats", () => {
    test("hide -> show -> hide cancels the first leave timer", async () => {
        const left: string[] = [];
        const chats = createShownChats((key) => left.push(key), 40);

        const release1 = chats.show("b1:s1");
        release1();
        await Bun.sleep(20);
        const release2 = chats.show("b1:s1");
        await Bun.sleep(30);
        // First timer would have fired at 40ms; must be cancelled.
        expect(left).toEqual([]);

        release2();
        await Bun.sleep(20);
        // Still within the second 40ms delay.
        expect(left).toEqual([]);

        await Bun.sleep(35);
        expect(left).toEqual(["b1:s1"]);
    });

    test("calling a cleanup twice does not decrement another pane's show", async () => {
        const left: string[] = [];
        const chats = createShownChats((key) => left.push(key), 15);

        const release1 = chats.show("b1:s1");
        const release2 = chats.show("b1:s1");
        release1();
        release1();
        await Bun.sleep(30);
        expect(left).toEqual([]);
        expect(chats.keys()).toEqual(["b1:s1"]);

        release2();
        await Bun.sleep(30);
        expect(left).toEqual(["b1:s1"]);
    });
});
