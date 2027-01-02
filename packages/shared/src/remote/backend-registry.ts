import { randomBytes } from "node:crypto";
import { isApiToken } from "../utils/api-token";
import { readFile, rename, writeFile, rm } from "node:fs/promises";
import type { BackendRecord, DiscoveredBackend, MenuEntry, TunnelFailure } from "../types/backend";
import {
    backendIdFor,
    createListener,
    isSafeLabel,
    isStale,
    isValidPort,
    type DiscoveryListener,
} from "../discovery";
import {
    adoptUid,
    isMovableHost,
    matchesDiscovered,
    mergeForMenu,
    normalizeRecords,
    recordFromDiscovered,
    removeRecord,
    upsertRecord,
} from "./backend-records";
import type { TunnelResult } from "./tunnel-manager";

interface RegistryDeps {
    file: string;
    defaultUser: string;
    openTunnel(record: BackendRecord, backendPort: number): Promise<TunnelResult>;
    closeTunnel(id: string): void;
    /** Move a live ssh child from one record id to another, killing nothing. */
    rekeyTunnel(fromId: string, toId: string): void;
    readRemotePort(record: BackendRecord): Promise<{ port: number } | { failure: TunnelFailure }>;
    readRemoteToken(record: BackendRecord): Promise<{ token: string } | { failure: TunnelFailure }>;
    /** Check the machine at `address` holds this record's pinned host key and,
     *  if so, file that key under the new address too. */
    adoptMovedHost(record: BackendRecord, address: string): Promise<boolean>;
    fetchHostKeyFingerprint(record: BackendRecord): Promise<string>;
    trustHostKey(record: BackendRecord): Promise<void>;
    /** Drop a fingerprint scanned for `id`, so an edited or removed record is never
     *  pinned with key material read from its old endpoint. */
    forgetScannedHostKey(id: string): void;
}

interface AddBackendInput {
    host: string;
    user?: string;
    sshPort?: number;
    port?: number;
    instanceId?: string;
    token?: string;
}

interface BackendPatch {
    token?: string | null;
    displayName?: string;
    user?: string;
    sshPort?: number;
}

type AttachResult =
    { ok: true; origin: string; token?: string } | { ok: false; failure: TunnelFailure };

function unknownFailure(message: string): TunnelFailure {
    return { kind: "unknown", message, stderr: "" };
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function createRegistry(deps: RegistryDeps) {
    let records: BackendRecord[] = [];
    let discovered: DiscoveredBackend[] = [];
    /** This machine's own backend, which hears its own announcements. Learnt
     *  from local's handshake; until then its announcement is listed. */
    let localUid: string | null = null;
    let listener: DiscoveryListener | null = null;
    const origins = new Map<string, string>();
    const changeHandlers = new Set<() => void>();
    const seenHandlers = new Set<(id: string) => void>();

    function notifyChanged(): void {
        for (const handler of changeHandlers) handler();
    }

    /** Announcements from other backends: local is not a machine to add. */
    function remoteDiscovered(): DiscoveredBackend[] {
        return discovered.filter((entry) => entry.backendUid !== localUid);
    }

    function findRecord(id: string): BackendRecord | undefined {
        return records.find((entry) => entry.id === id);
    }

    /**
     * Writes are chained. Mutators on *different* ids are not serialized against
     * each other, and two concurrent writes to one path are not atomic. Each call
     * snapshots `records` when it is queued, so the last one queued carries the
     * newest state and lands last. A temp file and a rename keep a crash
     * mid-write from leaving a torn file, which `load` would read as no machines
     * and the next write would make permanent.
     *
     * The file can be shared: every TUI on a machine uses the same state dir. A
     * record on disk under an id this registry never held was saved by another
     * process after this one loaded, and is carried into the write rather than
     * overwritten. An id this registry did hold and no longer has was removed
     * here, and stays removed.
     */
    const ownIds = new Set<string>();
    async function foreignRecords(): Promise<BackendRecord[]> {
        try {
            const onDisk = normalizeRecords(JSON.parse(await readFile(deps.file, "utf-8")));
            return onDisk.filter((record) => !ownIds.has(record.id));
        } catch {
            return [];
        }
    }

    let persistChain: Promise<void> = Promise.resolve();
    function persist(): Promise<void> {
        // Updates replace `records` rather than mutate it, so the reference is
        // the state at the moment this write was queued.
        const snapshot = records;
        for (const record of snapshot) ownIds.add(record.id);
        const temp = `${deps.file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
        const write = persistChain.then(async () => {
            const merged = [...snapshot, ...(await foreignRecords())];
            try {
                await writeFile(temp, JSON.stringify(merged, null, 2), {
                    mode: 0o600,
                    flag: "wx",
                });
                await rename(temp, deps.file);
            } finally {
                await rm(temp, { force: true });
            }
        });
        persistChain = write.catch(() => {});
        return write;
    }

    async function load(): Promise<void> {
        try {
            records = normalizeRecords(JSON.parse(await readFile(deps.file, "utf-8")));
        } catch {
            records = [];
        }
        for (const record of records) ownIds.add(record.id);
    }

    /**
     * Candidate ports for this backend, best first. A list rather than a single
     * answer, because every source can be wrong and one of them is hostile.
     *
     * `backendUid` is broadcast in cleartext in every announce, so any peer on the
     * LAN knows every uid, and `matchesDiscovered` keys on the uid alone: a
     * spoofed announce matches a saved record without claiming its address. If
     * the beacon won, that peer could point a saved machine at a dead port for as
     * long as it announces, and the same match drives `onSeen`, which re-drives
     * the failing attach.
     *
     * A port we have actually reached goes first. The readiness probe rejects
     * anything that is not a Taskflow, so a wrong candidate costs a probe.
     */
    async function backendPortCandidates(
        record: BackendRecord,
    ): Promise<{ ports: number[]; refreshed: boolean } | TunnelFailure> {
        const live = discovered.find((entry) => matchesDiscovered(record, entry));
        const candidates: number[] = [];
        if (record.lastKnownPort) candidates.push(record.lastKnownPort);
        if (live && live.port !== record.lastKnownPort) candidates.push(live.port);
        if (candidates.length > 0) return { ports: candidates, refreshed: false };
        const result = await deps.readRemotePort(record);
        return "port" in result ? { ports: [result.port], refreshed: true } : result.failure;
    }

    /**
     * Registry mutations are serialized per backend id.
     *
     * Every mutator reads `records`, awaits, and writes back a value derived from
     * what it read, and `openTunnel` sits inside that window for up to ten seconds
     * of readiness probing. Unserialized, unchecking a machine while it connects
     * resurrects it: `upsertRecord` appends when the id is gone, so the attach's
     * stale snapshot reinstates the record with `attached: true` and an origin
     * pointing at the ssh child `removeBackend` just killed. A rename during an
     * attach is lost the same way.
     */
    const queues = new Map<string, Promise<unknown>>();
    function serialize<T>(id: string, work: () => Promise<T>): Promise<T> {
        const previous = queues.get(id) ?? Promise.resolve();
        const next = previous.then(work, work);
        queues.set(
            id,
            next.catch(() => {}),
        );
        return next;
    }

    /**
     * Ids `confirmBackend` moved away from, to the id they moved to. The renderer
     * keeps a row under its old id until the confirm resolves, so a detach or
     * removal the user starts in that window arrives under an id that no longer
     * names anything, and would otherwise succeed while the machine stays
     * attached. Aliases point from a provisional `host:instance` id to a uid,
     * which holds no `:`, so they cannot form a cycle; `seen` guards anyway.
     */
    const aliases = new Map<string, string>();
    function canonicalId(id: string): string {
        let current = id;
        const seen = new Set<string>();
        while (!findRecord(current) && !seen.has(current)) {
            const next = aliases.get(current);
            if (next === undefined) break;
            seen.add(current);
            current = next;
        }
        return current;
    }

    /** `serialize`, then carry the work over to the canonical id's queue when a
     *  confirm queued ahead of it moved the record. */
    function serializeCanonical<T>(id: string, work: (id: string) => Promise<T>): Promise<T> {
        return serialize(id, () => {
            const canonical = canonicalId(id);
            return canonical === id ? work(id) : serializeCanonical(canonical, work);
        });
    }

    function announceSeen(id: string): void {
        for (const handler of seenHandlers) handler(id);
    }

    /** A beacon's uid and source address, the pair a re-point probe is keyed by. */
    function sightingKey(entry: DiscoveredBackend): string {
        return `${entry.backendUid} ${entry.address}`;
    }

    /**
     * A saved machine's uid is announced from an address the record does not
     * dial: probe the host key there once, and re-point the record if it
     * matches (`adoptMovedHost`). Called once per (uid, address) appearance, so
     * a mismatch is not retried until that sighting leaves the list and comes
     * back. Serialized with the record's other mutations, and re-checked after
     * the probe: an edit or removal meanwhile wins.
     */
    function repointIfMoved(entry: DiscoveredBackend): void {
        const movedFrom = (record: BackendRecord): boolean =>
            record.backendUid === entry.backendUid &&
            isMovableHost(record) &&
            record.host !== entry.address;
        const record = records.find(movedFrom);
        if (!record) return;
        void serialize(record.id, async () => {
            const before = findRecord(record.id);
            const listed = discovered.some((live) => sightingKey(live) === sightingKey(entry));
            if (!before || !movedFrom(before) || !listed) return;
            const moved = await deps.adoptMovedHost(before, entry.address).catch(() => false);
            const current = findRecord(record.id);
            if (!moved || current?.host !== before.host || current.sshPort !== before.sshPort) {
                return;
            }
            deps.forgetScannedHostKey(current.id);
            records = upsertRecord(records, { ...current, host: entry.address });
            await persist();
            notifyChanged();
            // The renderer redials an attached machine it sees; that dial now
            // goes to the new address.
            if (current.attached) announceSeen(current.id);
        }).catch(() => {});
    }

    function remoteDiscoveredSignature(entries: DiscoveredBackend[], now: number): string {
        return entries
            .filter((entry) => entry.backendUid !== localUid)
            .map((entry) =>
                [
                    entry.backendUid,
                    entry.address,
                    entry.port,
                    entry.displayName,
                    entry.instanceId,
                    entry.protocolVersion,
                    entry.appVersion,
                    entry.os,
                    isStale(entry.lastSeenAt, now) ? "1" : "0",
                ].join("\0"),
            )
            .sort()
            .join("\n");
    }

    /** The listener's current list. A machine whose listener row switched to
     *  a new address in place shows up here as a new (uid, address) sighting. */
    function applyDiscovered(entries: DiscoveredBackend[]): void {
        const now = Date.now();
        const prevSig = remoteDiscoveredSignature(discovered, now);
        const before = new Set(discovered.map((entry) => entry.backendUid));
        const sightings = new Set(discovered.map(sightingKey));
        discovered = entries;
        for (const entry of entries) {
            if (!sightings.has(sightingKey(entry))) repointIfMoved(entry);
            if (before.has(entry.backendUid)) continue;
            const record = records.find((r) => matchesDiscovered(r, entry));
            if (record) announceSeen(record.id);
        }
        if (remoteDiscoveredSignature(entries, now) !== prevSig) {
            notifyChanged();
        }
    }

    async function startDiscovery(): Promise<void> {
        listener = createListener({ onChange: applyDiscovered });
        await listener.start();
    }

    /** Stops and drops the listener, so `startDiscovery` can run again. */
    function stopDiscovery(): void {
        listener?.stop();
        listener = null;
    }

    return {
        load,
        startDiscovery,
        stopDiscovery,

        async init(): Promise<void> {
            await load();
            await startDiscovery();
        },

        listBackends(): Promise<MenuEntry[]> {
            return Promise.resolve(mergeForMenu(records, remoteDiscovered(), Date.now()));
        },

        setLocalUid(uid: string): void {
            if (localUid === uid) return;
            localUid = uid;
            notifyChanged();
        },

        /** Records whose attached flag was persisted. The renderer dials these at
         *  launch; main deliberately does not, so there is one owner of the dial. */
        attachedRecordIds(): string[] {
            return records.filter((record) => record.attached).map((record) => record.id);
        },

        /** Every record with a live tunnel, and the origin that reaches it. */
        attached(): { id: string; origin: string; token?: string }[] {
            return [...origins].map(([id, origin]) => {
                const token = findRecord(id)?.token;
                return { id, origin, ...(token ? { token } : {}) };
            });
        },

        addBackend(input: AddBackendInput): Promise<BackendRecord> {
            const host = input.host.trim();
            const instanceId = input.instanceId ?? "main";
            if (!host) return Promise.reject(new Error("Enter a host name or address."));
            if (!isSafeLabel(instanceId)) {
                return Promise.reject(new Error(`"${instanceId}" is not a valid instance name.`));
            }
            for (const value of [input.sshPort, input.port]) {
                if (value !== undefined && !isValidPort(value)) {
                    return Promise.reject(new Error(`${String(value)} is not a valid port.`));
                }
            }
            const token = input.token || null;
            if (token !== null && !isApiToken(token))
                return Promise.reject(new Error("That access token is not valid."));
            const id = backendIdFor(host, instanceId);
            // Serialized: adding a host that is already saved must not overwrite
            // that record while an attach of it holds a stale copy.
            return serialize(id, async () => {
                const existing = findRecord(id);
                if (existing) return existing;
                const record: BackendRecord = {
                    id,
                    backendUid: null,
                    host,
                    instanceId,
                    displayName: host,
                    user: input.user || deps.defaultUser,
                    sshPort: input.sshPort ?? 22,
                    lastKnownPort: input.port ?? null,
                    token,
                    attached: false,
                    addedAt: new Date().toISOString(),
                };
                records = upsertRecord(records, record);
                await persist();
                notifyChanged();
                return record;
            });
        },

        /**
         * Save a seen-but-unsaved menu entry. Its id is `backendIdFor(address,
         * instanceId)`, the id the saved record will have; the record is
         * provisional (`recordFromDiscovered`) until a handshake confirms who it is.
         */
        addDiscoveredBackend(entryId: string): Promise<BackendRecord | null> {
            return serialize(entryId, async () => {
                const now = Date.now();
                const live = remoteDiscovered().find(
                    (entry) =>
                        backendIdFor(entry.address, entry.instanceId) === entryId &&
                        !isStale(entry.lastSeenAt, now),
                );
                if (!live) return null;
                const existing = findRecord(entryId);
                if (existing) return existing;
                const record = recordFromDiscovered(
                    live,
                    deps.defaultUser,
                    new Date(now).toISOString(),
                );
                records = upsertRecord(records, record);
                await persist();
                notifyChanged();
                return record;
            });
        },

        attachBackend(requestedId: string): Promise<AttachResult> {
            return serializeCanonical(requestedId, async (id): Promise<AttachResult> => {
                const record = findRecord(id);
                if (!record) return { ok: false, failure: unknownFailure("No such backend") };

                const candidates = await backendPortCandidates(record);
                if ("kind" in candidates) return { ok: false, failure: candidates };

                let tunnel: TunnelResult = {
                    ok: false,
                    failure: unknownFailure("No candidate port"),
                };
                let port = 0;
                const terminalKinds = new Set([
                    "unknown-host-key",
                    "changed-host-key",
                    "auth-refused",
                    "bad-destination",
                    "no-ssh-binary",
                ]);
                for (const candidate of candidates.ports) {
                    tunnel = await deps.openTunnel(record, candidate);
                    if (tunnel.ok) {
                        port = candidate;
                        break;
                    }
                    if (terminalKinds.has(tunnel.failure.kind)) {
                        break;
                    }
                    if (!candidates.refreshed && candidate === candidates.ports.at(-1)) {
                        candidates.refreshed = true;
                        const fresh = await deps.readRemotePort(record);
                        if ("port" in fresh && !candidates.ports.includes(fresh.port)) {
                            candidates.ports.push(fresh.port);
                        }
                    }
                }
                if (!tunnel.ok) return tunnel;

                // Re-read: serialization keeps other mutators out of this window,
                // but a removal queued before us leaves nothing to attach.
                const current = findRecord(id);
                if (!current) {
                    deps.closeTunnel(id);
                    return { ok: false, failure: unknownFailure("Backend was removed") };
                }

                let token = current.token;
                if (token === null) {
                    const read = await deps.readRemoteToken(current);
                    if ("token" in read) token = read.token;
                }
                const origin = `http://127.0.0.1:${tunnel.localPort}`;
                origins.set(id, origin);
                records = upsertRecord(records, {
                    ...current,
                    token,
                    attached: true,
                    lastKnownPort: port,
                });
                await persist();
                notifyChanged();
                return { ok: true, origin, ...(token === null ? {} : { token }) };
            });
        },

        refreshToken(
            requestedId: string,
        ): Promise<{ ok: true; token: string } | { ok: false; failure: TunnelFailure }> {
            return serializeCanonical(requestedId, async (id) => {
                const record = findRecord(id);
                if (!record) return { ok: false, failure: unknownFailure("No such backend") };
                const result = await deps.readRemoteToken(record);
                if ("failure" in result) return { ok: false, failure: result.failure };
                records = upsertRecord(records, { ...record, token: result.token });
                await persist();
                notifyChanged();
                return { ok: true, token: result.token };
            });
        },

        /**
         * Close the tunnel. `keepIntent` leaves the persisted `attached` flag set:
         * the caller is about to redial, and a redial that fails must not read
         * as the user having detached the machine.
         */
        detachBackend(requestedId: string, options?: { keepIntent?: boolean }): Promise<void> {
            return serializeCanonical(requestedId, async (id) => {
                deps.closeTunnel(id);
                origins.delete(id);
                const record = findRecord(id);
                if (record && !options?.keepIntent) {
                    records = upsertRecord(records, { ...record, attached: false });
                    await persist();
                }
                notifyChanged();
            });
        },

        /**
         * The ssh child for `id` exited without being closed. Its origin now points
         * at nothing. The persisted `attached` flag stays: the user still wants
         * that machine, and the renderer's retry (or the next launch) redials it.
         */
        tunnelExited(id: string): Promise<void> {
            return serialize(id, () => {
                if (origins.delete(id)) notifyChanged();
                return Promise.resolve();
            });
        },

        /**
         * The renderer completed a handshake and learned who this really is.
         * Rekeying happens here rather than at attach time because only the
         * renderer has a socket, and a beacon-advertised uid is a hint anyone on
         * the LAN can forge.
         *
         * Two cases, and conflating them breaks the common one. **Rename** is the
         * first successful attach of any record that had no uid yet, which is every
         * manual connect: the record, its origin and its ssh child move to the uid,
         * and the renderer's live connection is still the only one there is.
         * **Merge** is the alias case: a record already holds this uid *and* has a
         * live origin, so the newcomer's connection and tunnel are surplus.
         *
         * Rejects, touching nothing, when the uid is outside the safe label set
         * (it could spell a provisional `host:instance` id and merge two
         * machines), when the record is gone, and when an already-confirmed record
         * answers with a different uid: that is a different backend on that host
         * and port, and adopting it would hand this record's attached flag and
         * tunnel to whoever answered.
         */
        confirmBackend(
            requestedId: string,
            info: { backendUid: string; protocolVersion: number },
        ): Promise<{ id: string; merged: boolean }> {
            return serializeCanonical(requestedId, async (id) => {
                const uid = info.backendUid;
                if (!isSafeLabel(uid)) throw new Error(`"${uid}" is not a valid backend uid.`);
                const initialRecord = findRecord(id);
                if (!initialRecord) throw new Error("No such backend");
                if (initialRecord.backendUid !== null && initialRecord.backendUid !== uid) {
                    throw new Error(
                        `${initialRecord.displayName} answered as a different backend than the one saved.`,
                    );
                }
                if (id === uid) return { id, merged: false };

                // Acquire the target uid's queue too so concurrent attachBackend(uid)
                // or refreshToken(uid) cannot race the merge, rekey, or persist.
                // Provisional ids hold `:` and uids never do, giving strict lock ordering.
                return serialize(uid, async () => {
                    const record = findRecord(id);
                    if (!record) throw new Error("No such backend");
                    if (record.backendUid !== null && record.backendUid !== uid) {
                        throw new Error(
                            `${record.displayName} answered as a different backend than the one saved.`,
                        );
                    }

                    // Merge only when the canonical record is live. A saved but
                    // detached record under this uid has nothing worth keeping, so
                    // that case is a rename onto it: the records still merge
                    // (`adoptUid` handles both) and the renderer keeps its connection.
                    const merged = origins.has(uid);

                    records = adoptUid(records, id, uid);
                    aliases.set(id, uid);
                    deps.forgetScannedHostKey(id);

                    const origin = origins.get(id);
                    origins.delete(id);
                    if (merged) {
                        // The canonical record keeps what it had. This tunnel is
                        // surplus, and nothing would ever close it by this id again.
                        deps.closeTunnel(id);
                    } else {
                        // Carry the live tunnel and origin across, or `closeTunnel(uid)`
                        // on the next detach kills nothing and leaks an ssh child.
                        deps.rekeyTunnel(id, uid);
                        if (origin) origins.set(uid, origin);
                    }

                    await persist();
                    notifyChanged();
                    return { id: uid, merged };
                });
            });
        },

        updateBackend(
            requestedId: string,
            patch: BackendPatch,
        ): Promise<{ ok: boolean; reason?: string }> {
            return serializeCanonical(requestedId, async (id) => {
                const record = findRecord(id);
                if (!record) return { ok: false, reason: "No such backend" };
                if (patch.sshPort !== undefined && !isValidPort(patch.sshPort)) {
                    return { ok: false, reason: `${String(patch.sshPort)} is not a valid port.` };
                }
                if (patch.token !== undefined && patch.token !== null && !isApiToken(patch.token)) {
                    return { ok: false, reason: "That access token is not valid." };
                }
                // Named fields only: the patch arrives over IPC, and spreading it
                // whole would let it rewrite `id` or `backendUid`.
                const next: BackendRecord = {
                    ...record,
                    token: patch.token === undefined ? record.token : patch.token,
                    displayName:
                        typeof patch.displayName === "string"
                            ? patch.displayName
                            : record.displayName,
                    user: typeof patch.user === "string" ? patch.user : record.user,
                    sshPort: patch.sshPort ?? record.sshPort,
                };
                deps.forgetScannedHostKey(id);
                records = upsertRecord(records, next);
                await persist();
                notifyChanged();
                return { ok: true };
            });
        },

        removeBackend(requestedId: string): Promise<{ ok: boolean; reason?: string }> {
            return serializeCanonical(requestedId, async (id) => {
                deps.closeTunnel(id);
                deps.forgetScannedHostKey(id);
                origins.delete(id);
                records = removeRecord(records, id);
                await persist();
                notifyChanged();
                return { ok: true };
            });
        },

        async getHostFingerprint(
            id: string,
        ): Promise<{ ok: true; fingerprint: string } | { ok: false; reason: string }> {
            const record = findRecord(canonicalId(id));
            if (!record) return { ok: false, reason: "No such backend" };
            try {
                return { ok: true, fingerprint: await deps.fetchHostKeyFingerprint(record) };
            } catch (error) {
                return { ok: false, reason: errorMessage(error) };
            }
        },

        async trustBackendHost(id: string): Promise<{ ok: boolean; reason?: string }> {
            const record = findRecord(canonicalId(id));
            if (!record) return { ok: false, reason: "No such backend" };
            try {
                await deps.trustHostKey(record);
                return { ok: true };
            } catch (error) {
                return { ok: false, reason: errorMessage(error) };
            }
        },

        originFor(id: string): string | null {
            return origins.get(id) ?? null;
        },

        onChanged(handler: () => void): () => void {
            changeHandlers.add(handler);
            return () => changeHandlers.delete(handler);
        },

        onSeen(handler: (id: string) => void): () => void {
            seenHandlers.add(handler);
            return () => seenHandlers.delete(handler);
        },

        probe(): void {
            listener?.probe();
        },

        /** Feed the discovery cache as the listener would, without a socket.
         *  Tests only: the port preference and re-point rules are the point and
         *  they are not reachable otherwise. */
        __setDiscoveredForTest(entries: DiscoveredBackend[]): void {
            applyDiscovered(entries);
        },

        stop: stopDiscovery,
    };
}

type BackendRegistry = ReturnType<typeof createRegistry>;

export { createRegistry };
export type { BackendRegistry };
