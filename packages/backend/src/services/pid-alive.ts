/** False only when no such process exists: one that belongs to someone else is alive. */
export function isPidAlive(pid: number): boolean {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        const code = error instanceof Error && "code" in error ? error.code : undefined;
        return code !== "ESRCH";
    }
}
