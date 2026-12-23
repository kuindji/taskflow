import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { createPushKeyStore } from "../../src/services/push/push-key-store";

const KEYCHAIN = "/Users/some one/Library/Keychains/login.keychain-db";
const SERVICE = "taskflow-apns-key";
const IDS = { keyId: "ABC1234567", teamId: "9SX8S58CA8" };

function p8File(namedCurve = "P-256"): string {
    return generateKeyPairSync("ec", { namedCurve })
        .privateKey.export({ type: "pkcs8", format: "pem" })
        .toString();
}

interface SecurityResult {
    exitCode: number;
    stdout: string;
    stderr: string;
}

const done = (stdout = ""): SecurityResult => ({ exitCode: 0, stdout, stderr: "" });

/** `/usr/bin/security` with its items in a map. `answer` can stand in for a command. */
function fakeSecurity(items = new Map<string, string>()) {
    const calls: { args: string[]; stdin?: string }[] = [];
    const fake = {
        items,
        calls,
        answer: undefined as ((command: string) => SecurityResult | undefined) | undefined,
        /** How often the item was read. */
        reads: () => calls.filter((call) => call.args[0] === "find-generic-password").length,
        async run(args: string[], stdin?: string): Promise<SecurityResult> {
            calls.push({ args, stdin });
            const forced = fake.answer?.(args[0]);
            if (forced) return forced;
            if (args[0] === "login-keychain") return done(`    "${KEYCHAIN}"\n`);
            if (args[0] === "-i") {
                const line =
                    /^add-generic-password -U -s "([^"]+)" -a "([^"]+)" -w "([^"]+)" "([^"]+)"\n$/.exec(
                        stdin ?? "",
                    );
                if (!line) return { exitCode: 0, stdout: "", stderr: "usage" };
                items.set([line[4], line[1], line[2]].join("|"), line[3]);
                return done();
            }
            const option = (name: string) => args[args.indexOf(name) + 1];
            const id = [args.at(-1), option("-s"), option("-a")].join("|");
            const value = items.get(id);
            if (value === undefined) {
                return { exitCode: 44, stdout: "", stderr: "could not be found in the keychain" };
            }
            if (args[0] === "delete-generic-password") {
                items.delete(id);
                return done("attributes");
            }
            return done(args.includes("-w") ? `${value}\n` : "");
        },
    };
    return fake;
}

function setup(account = "uid-1", security = fakeSecurity()) {
    const open = () =>
        createPushKeyStore({ account, platform: "darwin", runSecurity: security.run });
    return { security, open, store: open() };
}

async function rejection(promise: Promise<unknown>): Promise<string> {
    try {
        await promise;
    } catch (error) {
        return Bun.inspect(error);
    }
    throw new Error("expected a rejection");
}

describe("push key store", () => {
    test("keeps the key for the next start", async () => {
        const { store, open, security } = setup();
        expect(await store.status()).toEqual({ state: "none" });
        expect(await store.read()).toBeNull();

        const p8 = p8File();
        await store.set({ p8, ...IDS });

        for (const each of [store, open()]) {
            expect(await each.status()).toEqual({ state: "set", ...IDS });
            expect(await each.read()).toEqual({ p8, ...IDS });
        }
        expect([...security.items.keys()]).toEqual([`${KEYCHAIN}|${SERVICE}|uid-1`]);
    });

    test("stores a padded key file in its short form", async () => {
        const { store, open } = setup();
        const p8 = p8File();
        await store.set({ p8: `${p8}${"\n".repeat(8192)}`, ...IDS });
        expect((await open().read())?.p8).toBe(p8);
    });

    test("trims and upper-cases the IDs", async () => {
        const { store } = setup();
        await store.set({ p8: p8File(), keyId: " abc1234567 ", teamId: "9sx8s58ca8\n" });
        expect(await store.status()).toEqual({ state: "set", ...IDS });
    });

    test("fails when the item isn't there after a write that reported success", async () => {
        const { store, security } = setup();
        security.answer = (command) => (command === "-i" ? done() : undefined);
        expect(await rejection(store.set({ p8: p8File(), ...IDS }))).toContain(
            "Couldn't save the push key in the Keychain.",
        );
        expect(await store.status()).toEqual({ state: "none" });
    });

    test("fails when an older key is still there after a write that reported success", async () => {
        const { store, security } = setup();
        await store.set({ p8: p8File(), ...IDS });
        security.answer = (command) => (command === "-i" ? done() : undefined);
        await rejection(store.set({ p8: p8File(), keyId: "NEW1234567", teamId: IDS.teamId }));
        expect(await store.status()).toEqual({ state: "set", ...IDS });
    });

    test("accounts don't see each other's key", async () => {
        const one = setup("uid-1");
        const two = setup("uid-2", one.security);
        await one.store.set({ p8: p8File(), ...IDS });
        expect(await two.store.status()).toEqual({ state: "none" });
        await two.store.remove();
        expect(await one.open().status()).toEqual({ state: "set", ...IDS });
    });

    test("replaces and removes the key", async () => {
        const { store, open } = setup();
        await store.set({ p8: p8File(), ...IDS });
        const next = { p8: p8File(), keyId: "NEW1234567", teamId: IDS.teamId };
        await store.set(next);
        expect(await store.read()).toEqual(next);
        expect(await open().read()).toEqual(next);

        await store.remove();
        expect(await store.status()).toEqual({ state: "none" });
        expect(await open().read()).toBeNull();
        await store.remove();
    });

    test("reads the Keychain once until the key changes", async () => {
        const { store, open, security } = setup();
        await store.set({ p8: p8File(), ...IDS });
        const fresh = open();
        const before = security.reads();
        await Promise.all([fresh.read(), fresh.status(), fresh.read()]);
        expect(security.reads()).toBe(before + 1);
    });

    test("a refused read is an error, and isn't kept", async () => {
        const { store, open, security } = setup();
        await store.set({ p8: p8File(), ...IDS });
        const fresh = open();
        security.answer = (command) =>
            command === "find-generic-password"
                ? { exitCode: 36, stdout: "", stderr: "User interaction is not allowed." }
                : undefined;
        const message = "Couldn't read the push key from the Keychain.";
        expect(await fresh.status()).toEqual({ state: "error", message });
        expect(await rejection(fresh.read())).toContain(message);
        security.answer = undefined;
        expect(await fresh.status()).toEqual({ state: "set", ...IDS });
    });

    test("a Keychain that can't be found is an error, and is asked again", async () => {
        const { store, security } = setup();
        security.answer = () => ({ exitCode: 1, stdout: "", stderr: "" });
        expect((await store.status()).state).toBe("error");
        await rejection(store.remove());
        security.answer = undefined;
        expect(await store.status()).toEqual({ state: "none" });
    });

    test("an item that isn't a push key is an error, and can be replaced", async () => {
        const { store, open, security } = setup();
        for (const value of ["garbage", btoa("null"), btoa('{"p8":"x"}')]) {
            security.items.set(`${KEYCHAIN}|${SERVICE}|uid-1`, value);
            expect((await open().status()).state).toBe("error");
        }
        await store.set({ p8: p8File(), ...IDS });
        expect(await store.status()).toEqual({ state: "set", ...IDS });
    });

    test("a failed removal keeps the key", async () => {
        const { store, security } = setup();
        await store.set({ p8: p8File(), ...IDS });
        security.answer = (command) =>
            command === "delete-generic-password"
                ? { exitCode: 36, stdout: "", stderr: "" }
                : undefined;
        expect(await rejection(store.remove())).toContain(
            "Couldn't remove the push key from the Keychain.",
        );
        expect(await store.status()).toEqual({ state: "set", ...IDS });
    });

    test("is macOS only", async () => {
        const security = fakeSecurity();
        const store = createPushKeyStore({
            account: "uid-1",
            platform: "linux",
            runSecurity: security.run,
        });
        expect(await store.status()).toEqual({ state: "unsupported" });
        expect(await store.read()).toBeNull();
        await rejection(store.set({ p8: p8File(), ...IDS }));
        await store.remove();
        expect(security.calls).toEqual([]);
    });

    test("refuses wrong IDs and files without touching the Keychain", async () => {
        const { store, security } = setup();
        const p8 = p8File();
        const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 })
            .privateKey.export({ type: "pkcs8", format: "pem" })
            .toString();
        const publicKey = generateKeyPairSync("ec", { namedCurve: "P-256" })
            .publicKey.export({ type: "spki", format: "pem" })
            .toString();
        const cases = [
            [{ p8, ...IDS, keyId: "ABC123456" }, "Key ID must be 10 letters or digits"],
            [{ p8, ...IDS, keyId: "ABC-234567" }, "Key ID must be 10 letters or digits"],
            [{ p8, ...IDS, teamId: "" }, "Team ID must be 10 letters or digits"],
            [{ p8: "secret-text", ...IDS }, "That file isn't an Apple push key"],
            [{ p8: p8File("P-384"), ...IDS }, "That file isn't an Apple push key"],
            [{ p8: rsa, ...IDS }, "That file isn't an Apple push key"],
            [{ p8: publicKey, ...IDS }, "That file isn't an Apple push key"],
        ] as const;
        for (const [key, message] of cases) {
            const text = await rejection(store.set(key));
            expect(text).toContain(message);
            expect(text).not.toContain("secret-text");
        }
        expect(security.calls).toEqual([]);
    });

    test("refuses a line that security would cut, or that would hold a second command", async () => {
        for (const account of ["a".repeat(4096), 'uid"\ndelete-keychain']) {
            const { store, security } = setup(account);
            await rejection(store.set({ p8: p8File(), ...IDS }));
            expect(security.calls.some((call) => call.args[0] === "-i")).toBe(false);
        }
    });

    test("the key is never an argument, nor in an error", async () => {
        const { store, open, security } = setup();
        const p8 = p8File();
        await store.set({ p8, ...IDS });
        await open().read();
        const [stored] = [...security.items.values()];
        const secrets = [stored, p8, p8.split("\n")[1]];

        const texts: string[] = [];
        security.answer = (command) =>
            command === "login-keychain"
                ? undefined
                : { exitCode: 1, stdout: `${stored}\n${p8}`, stderr: `${stored}\n${p8}` };
        texts.push(await rejection(store.set({ p8, ...IDS })));
        texts.push(await rejection(store.remove()));
        texts.push(await rejection(open().read()));
        texts.push(JSON.stringify(await open().status()));
        security.answer = (command) => (command === "login-keychain" ? undefined : done(p8));
        texts.push(JSON.stringify(await open().status()), await rejection(open().read()));
        texts.push(...security.calls.flatMap((call) => call.args));

        for (const text of texts) {
            for (const secret of secrets) expect(text).not.toContain(secret);
        }
    });
});
