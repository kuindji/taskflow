import { Database } from "bun:sqlite";
import { existsSync } from "fs";
import { pathToFileURL } from "url";

/** Query another program's SQLite file without writing to it. Null when it can't be read. */
export function queryReadOnly<T>(dbPath: string, query: (db: Database) => T): T | null {
    const readFrom = (target: string): T => {
        const db = new Database(target, { readonly: true });
        try {
            return query(db);
        } finally {
            db.close();
        }
    };

    try {
        return readFrom(dbPath);
    } catch {
        // A cleanly closed WAL database has no -wal/-shm sidecars, so SQLite's
        // plain readonly open fails with SQLITE_CANTOPEN trying to create -shm.
        // Fall back to immutable only when no -wal sidecar exists so live WAL
        // rows are never bypassed.
        if (!existsSync(dbPath) || existsSync(`${dbPath}-wal`)) return null;
        try {
            return readFrom(`${pathToFileURL(dbPath).href}?mode=ro&immutable=1`);
        } catch {
            return null;
        }
    }
}
