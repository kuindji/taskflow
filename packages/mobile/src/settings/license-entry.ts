/** One package in `src/generated/licenses.json` (written by `scripts/gen-licenses.ts`). */
export interface LicenseEntry {
    name: string;
    version: string;
    /** The SPDX id or expression from the package's `license` field. */
    license: string;
    /** Index into `LicenseFile.texts` of its first LICENSE file, or null when it ships none. */
    text: number | null;
}

/** Many packages share a license text word for word, so each text is stored once. */
export interface LicenseFile {
    texts: string[];
    entries: LicenseEntry[];
}
