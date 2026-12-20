// Ported from t3code (MIT): apps/server/src/zipArchive.ts at 6e8a3394 (lazy promise ZIP reader).
import type { Readable } from "node:stream";
import * as yauzl from "yauzl";

export async function openZipArchive(archivePath: string) {
    const zip = await new Promise<yauzl.ZipFile>((resolve, reject) => {
        yauzl.open(
            archivePath,
            {
                lazyEntries: true,
                autoClose: false,
                validateEntrySizes: true,
                strictFileNames: true,
            },
            (error, archive) => {
                if (error || !archive)
                    reject(error ?? new Error("Could not open the verified archive"));
                else resolve(archive);
            },
        );
    });
    let archiveError: Error | undefined,
        closed = false;
    zip.on("error", (error: Error) => {
        archiveError = error;
    });
    zip.on("close", () => {
        closed = true;
    });
    return {
        next: () =>
            new Promise<yauzl.Entry | null>((resolve, reject) => {
                if (archiveError) {
                    reject(archiveError);
                    return;
                }
                const cleanup = () => {
                    zip.off("entry", onEntry);
                    zip.off("end", onEnd);
                    zip.off("error", onError);
                };
                const onEntry = (entry: yauzl.Entry) => {
                    cleanup();
                    resolve(entry);
                };
                const onEnd = () => {
                    cleanup();
                    resolve(null);
                };
                const onError = (error: Error) => {
                    cleanup();
                    reject(error);
                };
                zip.once("entry", onEntry);
                zip.once("end", onEnd);
                zip.once("error", onError);
                zip.readEntry();
            }),
        streamEntry: (entry: yauzl.Entry) =>
            new Promise<Readable>((resolve, reject) => {
                zip.openReadStream(entry, (error, stream) => {
                    if (error || !stream)
                        reject(error ?? new Error("Could not read archive member"));
                    else resolve(stream);
                });
            }),
        close: () =>
            new Promise<void>((resolve, reject) => {
                if (closed) {
                    resolve();
                    return;
                }
                const cleanup = () => {
                    zip.off("close", onClose);
                    zip.off("error", onError);
                };
                const onClose = () => {
                    cleanup();
                    resolve();
                };
                const onError = (error: Error) => {
                    cleanup();
                    reject(error);
                };
                zip.once("close", onClose);
                zip.once("error", onError);
                zip.close();
            }),
    };
}
