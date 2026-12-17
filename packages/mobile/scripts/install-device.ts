// Builds the app for a connected iPhone or iPad and installs it.
//
// Usage: bun scripts/install-device.ts --udid <id> [--configuration Debug|Release] [--generic]
//
// By default it builds for the device itself, so Xcode can register a new device with the team.
// `--generic` builds for any iOS device instead, which works while the phone is locked (only the
// install needs it unlocked) but can't register a device the team doesn't know yet.
//
// `expo run:ios` can hang at "Connecting" on a physical device, so this drives xcodebuild and
// devicectl directly. Extra environment (APP_VARIANT, EXPO_PUBLIC_PROBE) passes through to the
// prebuild and the Release bundle.
import { join } from "node:path";
import { parseArgs } from "node:util";

import { buildEnv, prepareNative, root, run, SCHEME, xcodebuildBase } from "./ios-build";

const { values } = parseArgs({
    options: {
        udid: { type: "string" },
        configuration: { type: "string", default: "Debug" },
        generic: { type: "boolean", default: false },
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

// Debug loads JS from Metro over the LAN, which needs the development ATS exception.
const env = buildEnv(configuration === "Debug" ? "development" : "production");
const derivedData = join(root, "ios", "build");

await prepareNative(env);
await run(
    [
        ...xcodebuildBase(configuration),
        "-destination",
        values.generic ? "generic/platform=iOS" : `id=${udid}`,
        "-derivedDataPath",
        derivedData,
        ...(values.generic ? [] : ["-allowProvisioningDeviceRegistration"]),
        "build",
    ],
    env,
);
const app = join(derivedData, "Build", "Products", `${configuration}-iphoneos`, `${SCHEME}.app`);
await run(["xcrun", "devicectl", "device", "install", "app", "--device", udid, app], env);
console.log(`Installed ${app}`);
