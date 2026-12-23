// Shared steps for the device install and the TestFlight upload scripts.
import { join } from "node:path";

import { fetchGhostty } from "./fetch-ghostty";

export const TEAM_ID = "9SX8S58CA8";
export const SCHEME = "Taskflow";
export const root = join(import.meta.dir, "..");

// Extra environment (APP_VARIANT, EXPO_PUBLIC_PROBE) passes through to the prebuild and the
// Release bundle. The variant defaults to the given one when the caller didn't set it.
export function buildEnv(defaultVariant: string): Record<string, string | undefined> {
    const env: Record<string, string | undefined> = { ...process.env };
    env.APP_VARIANT ??= defaultVariant;
    return env;
}

export async function run(cmd: string[], env: Record<string, string | undefined>): Promise<void> {
    console.log(`$ ${cmd.join(" ")}`);
    const proc = Bun.spawn(cmd, { cwd: root, env, stdout: "inherit", stderr: "inherit" });
    const code = await proc.exited;
    if (code !== 0) throw new Error(`${cmd[0]} exited with ${code}`);
}

// Downloads what the pods link, regenerates the native project for the variant, installs pods.
export async function prepareNative(env: Record<string, string | undefined>): Promise<void> {
    await fetchGhostty();
    await run(["bunx", "expo", "prebuild", "--platform", "ios", "--no-install"], env);
    await run(["pod", "install", "--project-directory=ios"], env);
}

// The xcodebuild arguments every build shares; callers add the destination and action.
export function xcodebuildBase(configuration: string): string[] {
    return [
        "xcodebuild",
        "-workspace",
        `ios/${SCHEME}.xcworkspace`,
        "-scheme",
        SCHEME,
        "-configuration",
        configuration,
        "-allowProvisioningUpdates",
        `DEVELOPMENT_TEAM=${TEAM_ID}`,
    ];
}
