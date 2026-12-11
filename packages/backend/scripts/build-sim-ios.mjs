import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";

if (process.platform !== "darwin") {
    process.exit(0);
}

const targetTripleByArch = {
    arm64: "arm64-apple-macos13.0",
    x64: "x86_64-apple-macos13.0",
};

const packageDirectory = join(import.meta.dir, "..");
const sourcePath = join(packageDirectory, "native", "taskflow-sim-ios.swift");
const mode = process.argv[2] ?? "dev";

function resolveTargets(arg) {
    if (arg === "dev") {
        const arch = process.arch in targetTripleByArch ? process.arch : "arm64";
        return [{ arch, outPath: join(packageDirectory, "dist", "taskflow-sim-ios") }];
    }
    if (arg === "current") {
        const arch = process.arch;
        if (!(arch in targetTripleByArch)) {
            throw new Error(`Unsupported macOS architecture: ${arch}`);
        }
        return [{ arch, outPath: join(packageDirectory, "dist", arch, "taskflow-sim-ios") }];
    }
    if (arg === "all") {
        return ["x64", "arm64"].map((arch) => ({
            arch,
            outPath: join(packageDirectory, "dist", arch, "taskflow-sim-ios"),
        }));
    }
    if (arg in targetTripleByArch) {
        return [{ arch: arg, outPath: join(packageDirectory, "dist", arg, "taskflow-sim-ios") }];
    }
    throw new Error(`Unsupported build-sim-ios target: ${arg}`);
}

const swiftc = Bun.which("swiftc");
if (!swiftc) {
    if (mode === "dev") {
        console.warn("swiftc not found; skipping taskflow-sim-ios dev build");
        process.exit(0);
    }
    console.error("swiftc is required to build macOS taskflow-sim-ios helper");
    process.exit(1);
}

const targets = resolveTargets(mode);

for (const { arch, outPath } of targets) {
    await mkdir(dirname(outPath), { recursive: true });
    const triple = targetTripleByArch[arch];
    console.log(`Building taskflow-sim-ios (${triple}) -> ${outPath}...`);
    const build = Bun.spawn([swiftc, "-O", "-target", triple, sourcePath, "-o", outPath], {
        cwd: packageDirectory,
        stdout: "inherit",
        stderr: "inherit",
    });
    const exitCode = await build.exited;
    if (exitCode !== 0) process.exit(exitCode);
}
