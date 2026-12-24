// Writes src/generated/licenses.json: every package in the app's production dependency closure,
// with its license and the text of its first LICENSE file, plus Lucide, the adapted code and the
// font listed in THIRD_PARTY_LICENSES.md. The output is sorted, so a second run makes no diff.
//
// Usage: bun packages/mobile/scripts/gen-licenses.ts
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import type { LicenseEntry, LicenseFile } from "../src/settings/license-entry";

/** An entry before its text is pooled. */
type RawEntry = Omit<LicenseEntry, "text"> & { text: string | null };

interface PackageJson {
    name?: string;
    version?: string;
    private?: boolean;
    license?: string | { type?: string };
    licenses?: { type?: string }[];
    dependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    peerDependenciesMeta?: Record<string, { optional?: boolean }>;
}

const APP_DIR = resolve(import.meta.dir, "..");
const REPO_DIR = resolve(APP_DIR, "../..");
const OUT_FILE = join(APP_DIR, "src/generated/licenses.json");
const T3CODE_COMMIT = "8f52da1d59d9f786251ff0bb2812e632a41fcfde";

function readPackageJson(dir: string): PackageJson {
    return JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as PackageJson;
}

/** Node resolution from `fromDir`: the nearest `node_modules/<name>` walking up. */
function resolvePackage(fromDir: string, name: string): string | null {
    let dir = fromDir;
    for (;;) {
        const candidate = join(dir, "node_modules", name);
        if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
        const parent = dirname(dir);
        if (parent === dir) return null;
        dir = parent;
    }
}

function licenseOf(pkg: PackageJson): string {
    if (typeof pkg.license === "string") return pkg.license;
    if (pkg.license?.type) return pkg.license.type;
    const types = (pkg.licenses ?? []).map((l) => l.type).filter((t): t is string => !!t);
    return types.length > 0 ? types.join(" OR ") : "UNKNOWN";
}

function licenseText(dir: string): string | null {
    const file = readdirSync(dir)
        .filter((name) => /^licen[cs]e/i.test(name))
        .sort()[0];
    return file ? readFileSync(join(dir, file), "utf8").trim() : null;
}

/** Runtime dependencies plus non-optional peers (the app provides them); never dev ones. */
function runtimeDependencies(pkg: PackageJson): string[] {
    const peers = Object.keys(pkg.peerDependencies ?? {}).filter(
        (name) => !pkg.peerDependenciesMeta?.[name]?.optional,
    );
    return [
        ...Object.keys(pkg.dependencies ?? {}),
        ...Object.keys(pkg.optionalDependencies ?? {}),
        ...peers,
    ];
}

function collect(): RawEntry[] {
    const entries = new Map<string, RawEntry>();
    const seen = new Set<string>();
    const queue: string[] = [realpathSync(APP_DIR)];
    while (queue.length > 0) {
        const dir = queue.shift();
        if (dir === undefined || seen.has(dir)) continue;
        seen.add(dir);
        const pkg = readPackageJson(dir);
        // The app and the workspace packages are Taskflow's own code.
        const own = dir === realpathSync(APP_DIR) || pkg.name?.startsWith("@taskflow/") === true;
        if (!own && pkg.name && pkg.version) {
            entries.set(`${pkg.name}@${pkg.version}`, {
                name: pkg.name,
                version: pkg.version,
                license: licenseOf(pkg),
                text: licenseText(dir),
            });
        }
        for (const name of runtimeDependencies(pkg)) {
            const resolved = resolvePackage(dir, name);
            if (resolved && !seen.has(resolved)) queue.push(resolved);
        }
    }
    return [...entries.values()];
}

/** The first fenced text block under a heading (`## t3code`, `### glog`) in THIRD_PARTY_LICENSES.md. */
function noticeText(heading: string): string {
    const doc = readFileSync(join(REPO_DIR, "THIRD_PARTY_LICENSES.md"), "utf8");
    const start = doc.indexOf(`\n${heading}\n`);
    if (start < 0) throw new Error(`THIRD_PARTY_LICENSES.md has no "${heading}" section`);
    const block = /```text\n([\s\S]*?)\n```/.exec(doc.slice(start));
    if (!block?.[1]) throw new Error(`"${heading}" has no license text block`);
    return block[1].trim();
}

/**
 * Native libraries linked into the binary that no npm manifest lists: React Native's prebuilt
 * ReactNativeDependencies framework, Hermes, expo-camera's ZXingObjC, and the terminal's
 * libghostty-vt with what is linked into it. Their notices live in
 * THIRD_PARTY_LICENSES.md under "Native libraries in the iOS app".
 */
const NATIVE_LIBRARIES: { name: string; version: string; license: string }[] = [
    { name: "glog", version: "0.3.5", license: "BSD-3-Clause" },
    { name: "double-conversion", version: "1.1.6", license: "BSD-3-Clause" },
    { name: "SocketRocket", version: "native", license: "BSD-3-Clause" },
    { name: "folly", version: "native", license: "Apache-2.0" },
    { name: "fmt", version: "native", license: "MIT" },
    { name: "boost", version: "native", license: "BSL-1.0" },
    { name: "Hermes", version: "native", license: "MIT" },
    {
        name: "LLVM (llvh, in Hermes)",
        version: "native",
        license: "Apache-2.0 WITH LLVM-exception",
    },
    { name: "dtoa (in Hermes)", version: "native", license: "dtoa" },
    { name: "fast_float", version: "8.0.0", license: "MIT" },
    { name: "ZXingObjC", version: "native", license: "Apache-2.0" },
    { name: "Ghostty (libghostty-vt)", version: "1.0.2", license: "MIT" },
    { name: "simdutf (in libghostty-vt)", version: "native", license: "MIT" },
    { name: "Highway (in libghostty-vt)", version: "native", license: "BSD-3-Clause" },
    { name: "Wuffs (in libghostty-vt)", version: "native", license: "MIT" },
];

/** The leading C block comment of a vendored source file, without the comment markers. */
function headerComment(file: string): string {
    const match = /^\/\*([\s\S]*?)\*\//.exec(readFileSync(file, "utf8"));
    if (!match?.[1]) throw new Error(`${file} has no license header`);
    return match[1]
        .split("\n")
        .map((line) => line.replace(/^\s*\* ?/, ""))
        .join("\n")
        .trim();
}

/**
 * Code vendored inside the markdown renderer's package, compiled into the app: its package
 * LICENSE names only Software Mansion.
 */
function vendoredMarkdownEntries(): RawEntry[] {
    const dir = resolvePackage(APP_DIR, "react-native-enriched-markdown");
    if (!dir) throw new Error("react-native-enriched-markdown is not installed");
    return [
        {
            name: "md4c (in react-native-enriched-markdown)",
            version: "enrmrkd",
            license: "MIT",
            text: headerComment(join(dir, "cpp/enrmrkd/enrmrkd.h")),
        },
        {
            name: "remend (in react-native-enriched-markdown)",
            version: "repair",
            license: "Apache-2.0",
            // LICENSE.remend is only the notice; the section adds the Apache-2.0 terms.
            text: noticeText("### remend"),
        },
    ];
}

/** Lucide, whose icons the app draws in the Pen hand (MOBILE_PLUGIN_ICONS): a devDependency of the UI package. */
function lucideEntry(): RawEntry {
    const dir = resolvePackage(join(REPO_DIR, "packages/ui"), "lucide-static");
    if (!dir) throw new Error("lucide-static is not installed");
    const pkg = readPackageJson(dir);
    return {
        name: "Lucide",
        version: pkg.version ?? "unknown",
        license: licenseOf(pkg),
        text: licenseText(dir),
    };
}

function adaptedEntries(): RawEntry[] {
    return [
        ...vendoredMarkdownEntries(),
        lucideEntry(),
        ...NATIVE_LIBRARIES.map((lib) => ({ ...lib, text: noticeText(`### ${lib.name}`) })),
        {
            name: "t3code",
            version: T3CODE_COMMIT.slice(0, 8),
            license: "MIT",
            text: noticeText("## t3code"),
        },
        {
            name: "JetBrains Mono",
            version: "2.304",
            license: "OFL-1.1",
            text: readFileSync(join(APP_DIR, "assets/fonts/OFL.txt"), "utf8").trim(),
        },
        {
            name: "Rubik",
            version: "2.300",
            license: "OFL-1.1",
            text: readFileSync(join(APP_DIR, "assets/fonts/Rubik-OFL.txt"), "utf8").trim(),
        },
    ];
}

const entries = [...collect(), ...adaptedEntries()].sort(
    (a, b) => a.name.localeCompare(b.name, "en") || a.version.localeCompare(b.version, "en"),
);
const texts: string[] = [];
const textIndex = new Map<string, number>();
const file: LicenseFile = {
    texts,
    entries: entries.map(({ text, ...rest }) => {
        if (text === null) return { ...rest, text: null };
        let index = textIndex.get(text);
        if (index === undefined) {
            index = texts.push(text) - 1;
            textIndex.set(text, index);
        }
        return { ...rest, text: index };
    }),
};
writeFileSync(OUT_FILE, `${JSON.stringify(file, null, 4)}\n`);
const missing = entries.filter((e) => e.text === null).map((e) => `${e.name}@${e.version}`);
console.log(`${entries.length} entries → ${OUT_FILE}`);
if (missing.length > 0) console.log(`No LICENSE file (license field only): ${missing.join(", ")}`);
