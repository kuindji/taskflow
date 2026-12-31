// Checks a signed build before it leaves this Mac. An app whose notification extension is missing,
// or can't read the message keys, installs and runs, but only ever shows the general text.
import { $ } from "bun";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

interface Entitlements {
    "application-identifier"?: string;
    "aps-environment"?: string;
    "keychain-access-groups"?: string[];
}

async function parse(plist: string): Promise<Entitlements> {
    return (await $`plutil -convert json -o - - < ${Buffer.from(plist)}`
        .quiet()
        .json()) as Entitlements;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Throws with what is wrong. The entitlements are the plists that `codesign` prints. */
export async function checkPushSigning(build: {
    app: string;
    extensions: string[];
    /** `extra.pushKeyGroup` of the config inside the app, where JavaScript saves the keys. */
    pushKeyGroup: unknown;
}): Promise<void> {
    const { pushKeyGroup } = build;
    const app = await parse(build.app);
    if (!app["aps-environment"]) throw new Error("The app is signed without aps-environment.");
    // The first group is where items without one are saved, such as the machines and their tokens.
    const appGroups = app["keychain-access-groups"];
    if (!same(appGroups, [app["application-identifier"], pushKeyGroup])) {
        throw new Error(`The app's Keychain groups are wrong: ${JSON.stringify(appGroups)}`);
    }
    if (build.extensions.length !== 1) {
        throw new Error("The notification extension is missing, or isn't the only one.");
    }
    const groups = (await parse(build.extensions[0]))["keychain-access-groups"];
    if (!same(groups, [pushKeyGroup])) {
        throw new Error(
            `The notification extension's Keychain groups are wrong: ${JSON.stringify(groups)}`,
        );
    }
}

function entitlementsOf(bundle: string): Promise<string> {
    return $`codesign -d --entitlements - --xml ${bundle}`.quiet().text();
}

export async function requirePushSigning(app: string): Promise<void> {
    const plugIns = join(app, "PlugIns");
    const files = await readdir(plugIns).catch(() => []);
    const extensions = files.filter((file) => file.endsWith(".appex"));
    const config = (await Bun.file(join(app, "EXConstants.bundle", "app.config")).json()) as {
        extra?: { pushKeyGroup?: unknown };
    };
    await checkPushSigning({
        app: await entitlementsOf(app),
        extensions: await Promise.all(
            extensions.map((file) => entitlementsOf(join(plugIns, file))),
        ),
        pushKeyGroup: config.extra?.pushKeyGroup,
    });
}
