export interface DraftImage {
    id: string;
    sessionKey: string;
    /** The composer it belongs to: the chat's draft, or the edit of a queued message. */
    scope: string;
    /** Grows with every image, so that they come back in order. */
    addedAt: number;
    file: File;
}

export interface DraftImageDb {
    all(): Promise<DraftImage[]>;
    put(image: DraftImage): Promise<void>;
    delete(id: string): Promise<void>;
}

const DB_NAME = "taskflow-drafts";
const STORE = "images";

function open(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, 1);
        request.onupgradeneeded = () => {
            request.result.createObjectStore(STORE, { keyPath: "id" });
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error("Not opened"));
    });
}

export function openDraftImageDb(): DraftImageDb {
    let opened: Promise<IDBDatabase> | null = null;

    /** Resolves once the change is on disk. */
    async function run<T>(
        mode: IDBTransactionMode,
        start: (store: IDBObjectStore) => IDBRequest<T>,
    ): Promise<T> {
        opened ??= open();
        let db: IDBDatabase;
        try {
            db = await opened;
        } catch (error) {
            // The next call tries again.
            opened = null;
            throw error;
        }
        db.onclose = () => (opened = null);
        return new Promise((resolve, reject) => {
            const transaction = db.transaction(STORE, mode, { durability: "strict" });
            const request = start(transaction.objectStore(STORE));
            transaction.oncomplete = () => resolve(request.result);
            transaction.onabort = () => reject(transaction.error ?? new Error("Not stored"));
        });
    }

    return {
        all: () => run("readonly", (store) => store.getAll() as IDBRequest<DraftImage[]>),
        put: async (image) => {
            await run("readwrite", (store) => store.put(image));
        },
        delete: async (id) => {
            await run("readwrite", (store) => store.delete(id));
        },
    };
}
