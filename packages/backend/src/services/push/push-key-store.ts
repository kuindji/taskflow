import { createPrivateKey, type KeyObject } from "node:crypto";
import type { PushKeySetPayload, PushKeyStatus } from "@taskflow/shared";
import { captureCliOutput, isRecord } from "../cli-probe";

const SERVICE = "taskflow-apns-key";
const SECURITY_TIMEOUT_MS = 10_000;
/** What `security` exits with when there is no such item. */
const NOT_FOUND = 44;
/** `security -i` reads a line into a buffer of this many bytes and cuts what doesn't fit. */
const LINE_BUFFER_BYTES = 4096;

const READ_FAILED = "Couldn't read the push key from the Keychain.";
const SAVE_FAILED = "Couldn't save the push key in the Keychain.";
const REMOVE_FAILED = "Couldn't remove the push key from the Keychain.";

export type PushKey = PushKeySetPayload;

export interface PushKeyStore {
    status(): Promise<PushKeyStatus>;
    /** Null when there is no key. Throws when the Keychain refuses. */
    read(): Promise<PushKey | null>;
    set(key: PushKey): Promise<void>;
    remove(): Promise<void>;
}

interface SecurityResult {
    exitCode: number;
    stdout: string;
    stderr: string;
}

interface PushKeyStoreDeps {
    /** `config.backendUid`: every config folder has a key of its own. */
    account: string;
    platform?: NodeJS.Platform;
    runSecurity?: (args: string[], stdin?: string) => Promise<SecurityResult>;
}

async function runSecurityTool(args: string[], stdin?: string): Promise<SecurityResult> {
    const result = await captureCliOutput(["/usr/bin/security", ...args], {
        stdin,
        timeoutMs: SECURITY_TIMEOUT_MS,
    });
    if (!result) throw new Error("security took too long");
    return result;
}

function normalizeId(value: string, name: string): string {
    const id = value.trim().toUpperCase();
    if (!/^[A-Z0-9]{10}$/.test(id)) throw new Error(`${name} must be 10 letters or digits`);
    return id;
}

/** The key in its short form: a file may have any amount of text around it. */
function normalizeP8(p8: string): string {
    let key: KeyObject | null = null;
    try {
        key = createPrivateKey(p8);
    } catch {
        // The parser's own error could quote the file.
    }
    if (key?.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
        throw new Error("That file isn't an Apple push key");
    }
    return key.export({ type: "pkcs8", format: "pem" }).toString();
}

function encodeKey({ p8, keyId, teamId }: PushKey): string {
    return Buffer.from(JSON.stringify({ p8, keyId, teamId })).toString("base64");
}

/** Throws when the text isn't a stored key. */
function decodeKey(stored: string): PushKey {
    const value: unknown = JSON.parse(Buffer.from(stored, "base64").toString());
    if (
        !isRecord(value) ||
        typeof value.p8 !== "string" ||
        typeof value.keyId !== "string" ||
        typeof value.teamId !== "string"
    ) {
        throw new Error("not a stored push key");
    }
    return { p8: value.p8, keyId: value.keyId, teamId: value.teamId };
}

/** One argument on a line for `security -i`. */
function quote(value: string): string {
    return `"${value.replace(/["\\]/g, "\\$&")}"`;
}

/**
 * The push key in the owner's login keychain. Its errors are written for people and never carry
 * what `security` printed, because that can hold the key.
 */
export function createPushKeyStore({
    account,
    platform = process.platform,
    runSecurity = runSecurityTool,
}: PushKeyStoreDeps): PushKeyStore {
    const supported = platform === "darwin";
    let keychain: string | undefined;
    /** Undefined until the Keychain has answered. */
    let known: PushKey | null | undefined;
    let last: Promise<unknown> = Promise.resolve();

    /** One step at a time, so a read can't bring back a key that is being replaced. */
    function queued<T>(step: () => Promise<T>): Promise<T> {
        const result = last.then(step);
        last = result.catch(() => {});
        return result;
    }

    /** Runs `step`, replacing whatever goes wrong in it with `message`. */
    async function guarded<T>(message: string, step: () => Promise<T>): Promise<T> {
        try {
            return await step();
        } catch {
            throw new Error(message);
        }
    }

    async function loginKeychain(): Promise<string> {
        if (keychain) return keychain;
        const { exitCode, stdout } = await runSecurity(["login-keychain"]);
        const path = stdout.trim().replace(/^"(.*)"$/, "$1");
        if (exitCode !== 0 || !path) throw new Error("no login keychain");
        keychain = path;
        return path;
    }

    async function load(): Promise<PushKey | null> {
        if (known !== undefined) return known;
        const { exitCode, stdout } = await runSecurity([
            "find-generic-password",
            "-s",
            SERVICE,
            "-a",
            account,
            "-w",
            await loginKeychain(),
        ]);
        if (exitCode === NOT_FOUND) known = null;
        else if (exitCode === 0) known = decodeKey(stdout.trim());
        else throw new Error("read refused");
        return known;
    }

    async function save(key: PushKey): Promise<void> {
        const value = encodeKey(key);
        // On stdin, because every process can see another one's arguments.
        const line = `add-generic-password -U -s ${quote(SERVICE)} -a ${quote(account)} -w ${quote(value)} ${quote(await loginKeychain())}`;
        if (/[\r\n]/.test(line) || Buffer.byteLength(line) + 1 >= LINE_BUFFER_BYTES) {
            throw new Error("not one line for security");
        }
        known = undefined;
        const { exitCode } = await runSecurity(["-i"], `${line}\n`);
        if (exitCode !== 0) throw new Error("write refused");
        // `security -i` can report success for a command that failed.
        const saved = await load();
        if (!saved || encodeKey(saved) !== value) throw new Error("not written");
    }

    async function removeItem(): Promise<void> {
        const path = await loginKeychain();
        known = undefined;
        const { exitCode } = await runSecurity([
            "delete-generic-password",
            "-s",
            SERVICE,
            "-a",
            account,
            path,
        ]);
        if (exitCode !== 0 && exitCode !== NOT_FOUND) throw new Error("removal refused");
        known = null;
    }

    const read = async () => (supported ? queued(() => guarded(READ_FAILED, load)) : null);

    return {
        async status() {
            if (!supported) return { state: "unsupported" };
            try {
                const key = await read();
                return key
                    ? { state: "set", keyId: key.keyId, teamId: key.teamId }
                    : { state: "none" };
            } catch {
                return { state: "error", message: READ_FAILED };
            }
        },
        read,
        async set({ p8, keyId, teamId }) {
            if (!supported) throw new Error("The push key can only be kept on a Mac.");
            const key = {
                keyId: normalizeId(keyId, "Key ID"),
                teamId: normalizeId(teamId, "Team ID"),
                p8: normalizeP8(p8),
            };
            await queued(() => guarded(SAVE_FAILED, () => save(key)));
        },
        async remove() {
            if (supported) await queued(() => guarded(REMOVE_FAILED, removeItem));
        },
    };
}
