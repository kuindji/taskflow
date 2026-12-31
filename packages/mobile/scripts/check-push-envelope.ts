// Runs the notification extension's decryption on this Mac, against what the computer's tests use.
//
// Usage: bun scripts/check-push-envelope.ts
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { root, run } from "./ios-build";

const dir = await mkdtemp(join(tmpdir(), "taskflow-push-envelope-"));
try {
    const check = join(dir, "check");
    await run(
        [
            ...["xcrun", "swiftc", "-swift-version", "6", "-warnings-as-errors", "-o", check],
            join(root, "targets", "notification-service", "PushEnvelope.swift"),
            join(import.meta.dir, "check-push-envelope.swift"),
        ],
        process.env,
    );
    const fixture = join(root, "..", "shared", "src", "push-relay", "fixtures", "envelope.json");
    await run([check, fixture], process.env);
} finally {
    await rm(dir, { recursive: true, force: true });
}
