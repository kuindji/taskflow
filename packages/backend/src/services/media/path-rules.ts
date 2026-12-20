export function isHomePath(path: string, windows: boolean): boolean {
    return path === "~" || path.startsWith("~/") || (windows && path.startsWith("~\\"));
}

/**
 * Windows forms that leave the local machine or the plain file namespace:
 * UNC (`\\host\share`, `//host/share`), device and Win32 namespaces (`\\?\`,
 * `\\.\`, `//?/`, `//./`), drive-relative `C:x`, and alternate data streams (a
 * `:` after the drive). Decided by string inspection, so a refused path never
 * reaches the filesystem (and never triggers SMB).
 */
export function isRefusedWindowsPath(path: string): boolean {
    if (/^[\\/]{2}/.test(path)) return true;
    if (/^[A-Za-z]:(?![\\/])/.test(path)) return true;
    return path.replace(/^[A-Za-z]:/, "").includes(":");
}
