// Builds the app for a connected iPhone or iPad and installs it.
//
// Usage: bun scripts/install-device.ts --udid <id> [--configuration Debug|Release]
//
// `expo run:ios` can hang at "Connecting" on a physical device, so this drives xcodebuild and
// devicectl directly. Extra environment (APP_VARIANT, EXPO_PUBLIC_PROBE) passes through to the
// prebuild and the Release bundle.
import { join } from "node:path";
import { parseArgs } from "node:util";

const TEAM_ID = "9SX8S58CA8";
const SCHEME = "Taskflow";

const { values } = parseArgs({
    options: {
        udid: { type: "string" },
        configuration: { type: "string", default: "Debug" },
    },
});
const udid = values.udid;
const configuration = values.configuration;
if (!udid || (configuration !== "Debug" && configuration !== "Release")) {
    console.error(
        "Usage: bun scripts/install-device.ts --udid <id> [--configuration Debug|Release]",
    );
    process.exit(2);
}

const root = join(import.meta.dir, "..");
// Debug loads JS from Metro over the LAN, which needs the development ATS exception.
const defaultVariant: string = configuration === "Debug" ? "development" : "production";
const env: Record<string, string | undefined> = { ...process.env };
env.APP_VARIANT ??= defaultVariant;
const derivedData = join(root, "ios", "build");

async function run(cmd: string[]): Promise<void> {
    console.log(`$ ${cmd.join(" ")}`);
    const proc = Bun.spawn(cmd, { cwd: root, env, stdout: "inherit", stderr: "inherit" });
    const code = await proc.exited;
    if (code !== 0) throw new Error(`${cmd[0]} exited with ${code}`);
}

await run(["bunx", "expo", "prebuild", "--platform", "ios", "--no-install"]);
await run(["pod", "install", "--project-directory=ios"]);
await run([
    "xcodebuild",
    "-workspace",
    `ios/${SCHEME}.xcworkspace`,
    "-scheme",
    SCHEME,
    "-configuration",
    configuration,
    // A generic destination builds while the device is locked; only the install needs it awake.
    "-destination",
    "generic/platform=iOS",
    "-derivedDataPath",
    derivedData,
    "-allowProvisioningUpdates",
    `DEVELOPMENT_TEAM=${TEAM_ID}`,
    "build",
]);
const app = join(derivedData, "Build", "Products", `${configuration}-iphoneos`, `${SCHEME}.app`);
await run(["xcrun", "devicectl", "device", "install", "app", "--device", udid, app]);
console.log(`Installed ${app}`);
