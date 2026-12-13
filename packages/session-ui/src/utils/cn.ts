import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]): string {
    return twMerge(clsx(inputs));
}

export function formatWorkspaceRelativePath(filePath: string, workspaceRoot?: string): string {
    if (!workspaceRoot) return filePath;
    const normalizedRoot = workspaceRoot.replace(/[\\/]+$/, "");
    if (!normalizedRoot) return filePath;
    if (filePath === normalizedRoot) return ".";
    if (filePath.startsWith(`${normalizedRoot}/`) || filePath.startsWith(`${normalizedRoot}\\`)) {
        return filePath.slice(normalizedRoot.length + 1);
    }
    return filePath;
}
