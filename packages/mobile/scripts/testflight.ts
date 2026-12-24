// Archives a production build and uploads it to App Store Connect for TestFlight.
//
// Usage: bun scripts/testflight.ts
//
// Signs in through the Apple account added to Xcode (Settings > Accounts). The app record for
// the bundle id must already exist in App Store Connect. Xcode raises the build number past the
// latest upload, so the version in app.config.ts only changes for a new release line.
import { $ } from "bun";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { buildEnv, prepareNative, root, run, SCHEME, TEAM_ID, xcodebuildBase } from "./ios-build";

/** Without it the app installs and runs, but never gets a notification. */
async function requirePushEntitlement(app: string): Promise<void> {
    const entitlements = await $`codesign -d --entitlements - --xml ${app}`.quiet().text();
    if (!entitlements.includes("<key>aps-environment</key>")) {
        throw new Error(`${app} is signed without aps-environment; nothing was uploaded.`);
    }
}

const env = buildEnv("production");
if (env.APP_VARIANT !== "production") {
    console.error("TestFlight builds use the production variant; unset APP_VARIANT.");
    process.exit(2);
}

// Not ios/build: pod install writes React Native's generated sources there.
const buildDir = join(root, "ios", "testflight");
const archive = join(buildDir, `${SCHEME}.xcarchive`);
const archivedApp = join(archive, "Products", "Applications", `${SCHEME}.app`);
const exportOptions = join(buildDir, "ExportOptions.plist");

await prepareNative(env);
await rm(buildDir, { recursive: true, force: true });
await run(
    [
        ...xcodebuildBase("Release"),
        "-destination",
        "generic/platform=iOS",
        "-archivePath",
        archive,
        "-derivedDataPath",
        join(buildDir, "DerivedData"),
        "archive",
    ],
    env,
);
await requirePushEntitlement(archivedApp);
await Bun.write(
    exportOptions,
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>method</key><string>app-store-connect</string>
    <key>destination</key><string>upload</string>
    <key>teamID</key><string>${TEAM_ID}</string>
    <key>signingStyle</key><string>automatic</string>
    <key>manageAppVersionAndBuildNumber</key><true/>
    <key>uploadSymbols</key><true/>
</dict>
</plist>
`,
);
await run(
    [
        "xcodebuild",
        "-exportArchive",
        "-archivePath",
        archive,
        "-exportOptionsPlist",
        exportOptions,
        "-exportPath",
        join(buildDir, "export"),
        "-allowProvisioningUpdates",
    ],
    env,
);
// The archive and its build products take a few gigabytes; App Store Connect keeps the build.
await rm(buildDir, { recursive: true, force: true });
console.log("Uploaded. The build shows in TestFlight once App Store Connect finishes processing.");
