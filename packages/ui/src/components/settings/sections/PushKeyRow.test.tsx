import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MSG, type PushKeyStatus, type PushTestResponse } from "@taskflow/shared";
import type { MobileAccessTransport } from "./MobileAccessSection";
import { PushKeyRow } from "./PushKeyRow";

// @ts-expect-error react act env flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const P8 = "-----BEGIN PRIVATE KEY-----\nc2VjcmV0\n-----END PRIVATE KEY-----\n";
const SET: PushKeyStatus = { state: "set", keyId: "ABC123DEFG", teamId: "9SX8S58CA8" };

const cleanups: (() => void)[] = [];

afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
    document.body.innerHTML = "";
});

type Answer = (type: string, payload: unknown, backendId: string) => unknown;

function mount(answer: Answer) {
    const requests: Array<{ backendId: string; type: string; payload: unknown }> = [];
    const transport: MobileAccessTransport = {
        async sendRequest<T>(backendId: string, type: string, payload?: unknown): Promise<T> {
            requests.push({ backendId, type, payload });
            return (await answer(type, payload, backendId)) as T;
        },
        onEvent: () => () => {},
    };
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    cleanups.push(() => act(() => root.unmount()));

    const show = (backendId: string) =>
        act(async () => {
            root.render(<PushKeyRow backendId={backendId} transport={transport} />);
        });
    const text = () => container.textContent ?? "";
    const button = (name: string) =>
        [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === name);
    const click = async (name: string) => {
        const target = button(name);
        if (!target) throw new Error(`no button ${name}`);
        await act(async () => {
            target.click();
            await Bun.sleep(5);
        });
    };
    const field = (label: string) => {
        const input = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
        if (!input) throw new Error(`no field ${label}`);
        return input;
    };
    const type = (label: string, value: string) =>
        act(async () => {
            const input = field(label);
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
                input,
                value,
            );
            input.dispatchEvent(new Event("input", { bubbles: true }));
        });
    const choose = (file: File) =>
        act(async () => {
            const input = container.querySelector<HTMLInputElement>('input[type="file"]');
            if (!input) throw new Error("no file input");
            Object.defineProperty(input, "files", { value: [file], configurable: true });
            input.dispatchEvent(new Event("change", { bubbles: true }));
        });
    const sent = (messageType: string) => requests.filter((r) => r.type === messageType);
    return { show, text, button, click, field, type, choose, sent };
}

const keyFile = (name = "AuthKey_ABC123DEFG.p8", content = P8) => new File([content], name);

describe("PushKeyRow", () => {
    test("without a key: the relay, a test, and a key only for those who want one", async () => {
        const row = mount(() => ({ state: "none" }));
        await row.show("mac");
        expect(row.text()).toContain(
            "Notifications go through Taskflow's relay, which can't read them. Add your own key only if you build the iPhone app yourself.",
        );
        expect(row.text()).not.toContain("developer.apple.com");
        expect(row.button("Send test")?.disabled).toBe(false);
        expect(row.button("Choose .p8 file")).toBeUndefined();
        expect(document.querySelector("input")).toBeNull();
    });

    test("adding a key: a file, two IDs, Save, where to get one, and a way back", async () => {
        const row = mount(() => ({ state: "none" }));
        await row.show("mac");
        await row.click("Add your own key");
        expect(row.button("Choose .p8 file")).toBeDefined();
        expect(row.button("Save")?.disabled).toBe(true);
        expect(row.button("Send test")).toBeUndefined();
        const text = row.text();
        const help = text.indexOf("Create an APNs key for all topics at developer.apple.com");
        expect(help).toBeGreaterThan(text.indexOf("Save"));
        await row.click("Cancel");
        expect(row.button("Add your own key")).toBeDefined();
        expect(row.text()).not.toContain("developer.apple.com");
    });

    test("with a key: its IDs and what can be done with it", async () => {
        const row = mount(() => SET);
        await row.show("mac");
        expect(row.text()).toContain(
            "Key ABC123DEFG, team 9SX8S58CA8. Kept in this Mac's Keychain.",
        );
        for (const name of ["Send test", "Replace", "Remove"]) {
            expect(row.button(name)).toBeDefined();
        }
        expect(row.button("Save")).toBeUndefined();
        expect(row.text()).toContain("Create an APNs key for all topics at developer.apple.com");
        expect(row.text()).not.toContain("relay");
    });

    test("on another system: the relay and a test, and no key to add", async () => {
        const results = [{ deviceName: "iPhone", ok: true, message: null }];
        const row = mount((type) =>
            type === MSG.PUSH_TEST ? { results } : { state: "unsupported" },
        );
        await row.show("linux");
        expect(row.text()).toContain(
            "Notifications go through Taskflow's relay, which can't read them.",
        );
        expect(row.text()).not.toContain("your own key");
        expect(document.querySelectorAll("button")).toHaveLength(1);
        await row.click("Send test");
        expect(row.text()).toContain("iPhone: sent");
    });

    test("a Keychain that refuses says so and can be asked again", async () => {
        let status: PushKeyStatus = { state: "error", message: "Couldn't read the push key." };
        const row = mount(() => status);
        await row.show("mac");
        expect(row.text()).toContain("Couldn't read the push key.");
        expect(row.button("Replace")).toBeDefined();
        expect(row.button("Remove")).toBeDefined();
        status = SET;
        await row.click("Try again");
        expect(row.text()).toContain("Key ABC123DEFG");
        expect(row.text()).not.toContain("Couldn't read the push key.");
    });

    test("Apple's file name fills in the key ID; another name leaves what was typed", async () => {
        const row = mount(() => ({ state: "none" }));
        await row.show("mac");
        await row.click("Add your own key");
        await row.choose(keyFile());
        expect(row.field("Key ID").value).toBe("ABC123DEFG");
        expect(row.text()).toContain("AuthKey_ABC123DEFG.p8");
        await row.type("Key ID", "TYPED12345");
        await row.choose(keyFile("mine.p8"));
        expect(row.field("Key ID").value).toBe("TYPED12345");
    });

    test("Save sends the file's text and forgets the file", async () => {
        const row = mount((type) => (type === MSG.PUSH_KEY_SET ? SET : { state: "none" }));
        await row.show("mac");
        await row.click("Add your own key");
        await row.choose(keyFile());
        await row.type("Team ID", "9SX8S58CA8");
        await row.click("Save");
        expect(row.sent(MSG.PUSH_KEY_SET)).toEqual([
            {
                backendId: "mac",
                type: MSG.PUSH_KEY_SET,
                payload: { p8: P8, keyId: "ABC123DEFG", teamId: "9SX8S58CA8" },
            },
        ]);
        expect(row.text()).toContain("Key ABC123DEFG, team 9SX8S58CA8.");
        await row.click("Replace");
        expect(row.text()).not.toContain("AuthKey_ABC123DEFG.p8");
        expect(row.button("Save")?.disabled).toBe(true);
    });

    test("a refused key shows the reason, keeps the IDs and forgets the file", async () => {
        const row = mount((type) => {
            if (type === MSG.PUSH_KEY_SET) throw new Error("Team ID must be 10 letters or digits");
            return { state: "none" };
        });
        await row.show("mac");
        await row.click("Add your own key");
        await row.choose(keyFile());
        await row.type("Team ID", "short");
        await row.click("Save");
        expect(row.text()).toContain("Team ID must be 10 letters or digits");
        expect(row.field("Key ID").value).toBe("ABC123DEFG");
        expect(row.field("Team ID").value).toBe("short");
        expect(row.text()).not.toContain("AuthKey_ABC123DEFG.p8");
        expect(row.button("Save")?.disabled).toBe(true);
    });

    test("a failed replacement can have changed the key: the state is read again", async () => {
        let status: PushKeyStatus = SET;
        const row = mount((type) => {
            if (type !== MSG.PUSH_KEY_SET) return status;
            status = { state: "none" };
            throw new Error("Couldn't save the push key in the Keychain.");
        });
        await row.show("mac");
        await row.click("Replace");
        await row.choose(keyFile());
        await row.type("Team ID", "9SX8S58CA8");
        await row.click("Save");
        expect(row.text()).toContain("Couldn't save the push key in the Keychain.");
        await row.click("Cancel");
        expect(row.text()).toContain("Notifications go through Taskflow's relay");
        expect(row.text()).not.toContain("Key ABC123DEFG");
    });

    test("Replace can be cancelled", async () => {
        const row = mount(() => SET);
        await row.show("mac");
        await row.click("Replace");
        await row.choose(keyFile());
        await row.click("Cancel");
        expect(row.text()).toContain("Key ABC123DEFG, team 9SX8S58CA8.");
        await row.click("Replace");
        expect(row.text()).not.toContain("AuthKey_ABC123DEFG.p8");
        expect(row.sent(MSG.PUSH_KEY_SET)).toEqual([]);
    });

    test("Remove goes back to the relay; a failure keeps it and says why", async () => {
        let fail = true;
        const row = mount((type) => {
            if (type !== MSG.PUSH_KEY_REMOVE) return SET;
            if (fail) throw new Error("Couldn't remove the push key from the Keychain.");
            return { state: "none" };
        });
        await row.show("mac");
        await row.click("Remove");
        expect(row.text()).toContain("Couldn't remove the push key from the Keychain.");
        expect(row.button("Remove")).toBeDefined();
        fail = false;
        await row.click("Remove");
        expect(row.text()).not.toContain("Couldn't remove");
        expect(row.text()).toContain("Notifications go through Taskflow's relay");
        expect(row.button("Add your own key")).toBeDefined();
    });

    test("Send test shows the answer for each phone, or why nothing was sent", async () => {
        let answer: () => PushTestResponse = () => ({
            results: [
                { deviceName: "iPhone", ok: true, message: null },
                { deviceName: "iPad", ok: false, message: "Apple refused the key." },
            ],
        });
        const row = mount((type) => (type === MSG.PUSH_TEST ? answer() : SET));
        await row.show("mac");
        const scrolled = spyOn(HTMLElement.prototype, "scrollIntoView");
        cleanups.push(() => scrolled.mockRestore());
        await row.click("Send test");
        // The answer can be below what the dialog shows.
        expect(scrolled).toHaveBeenCalledTimes(1);
        expect(row.text()).toContain("iPhone: sent");
        expect(row.text()).toContain("iPad: Apple refused the key.");
        answer = () => {
            throw new Error("No phone is registered for notifications");
        };
        await row.click("Send test");
        expect(row.text()).toContain("No phone is registered for notifications");
        expect(row.text()).not.toContain("iPhone: sent");
    });

    test("without a key a test can fail for one phone and says why", async () => {
        const message = "Open Taskflow on this device once, so it can receive notifications.";
        const results = [{ deviceName: "iPad", ok: false, message }];
        const row = mount((type) => (type === MSG.PUSH_TEST ? { results } : { state: "none" }));
        await row.show("mac");
        await row.click("Send test");
        expect(row.text()).toContain(`iPad: ${message}`);
        // It was about the state before.
        await row.click("Add your own key");
        expect(row.text()).not.toContain("iPad");
    });

    test("one thing at a time", async () => {
        const answer = Promise.withResolvers<PushTestResponse>();
        const row = mount((type) => (type === MSG.PUSH_TEST ? answer.promise : SET));
        await row.show("mac");
        await row.click("Send test");
        for (const name of ["Send test", "Replace", "Remove"]) {
            expect(row.button(name)?.disabled).toBe(true);
        }
        await act(async () => answer.resolve({ results: [] }));
        expect(row.button("Remove")?.disabled).toBe(false);
    });

    test("another machine shows nothing of the one before", async () => {
        const answer = Promise.withResolvers<PushTestResponse>();
        const row = mount((type, _payload, backendId) => {
            if (type === MSG.PUSH_TEST) return answer.promise;
            return backendId === "a" ? SET : { state: "none" };
        });
        await row.show("a");
        await row.click("Send test");
        await row.show("b");
        await act(async () => {
            answer.resolve({ results: [{ deviceName: "iPhone", ok: true, message: null }] });
        });
        expect(row.text()).not.toContain("iPhone: sent");
        expect(row.text()).not.toContain("ABC123DEFG");
        expect(row.button("Add your own key")?.disabled).toBe(false);
    });

    test("a file too big for a key is refused unread", async () => {
        const row = mount(() => ({ state: "none" }));
        await row.show("mac");
        await row.click("Add your own key");
        await row.type("Team ID", "9SX8S58CA8");
        await row.choose(keyFile("AuthKey_ABC123DEFG.p8", "x".repeat(10 * 1024 + 1)));
        expect(row.text()).toContain("That file isn't an Apple push key");
        expect(row.field("Key ID").value).toBe("");
        expect(row.button("Save")?.disabled).toBe(true);
    });
});
