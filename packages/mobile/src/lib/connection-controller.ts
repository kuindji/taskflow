import {
    checkMobileProtocol,
    ConnectionLostError,
    mobileBackendId,
    type MobileClient,
    type MobileTarget,
    type PairExchangeResult,
} from "@taskflow/mobile-core";
import type { SdkSessionMedia, SdkTransport } from "@taskflow/session-ui/core";
import { MOBILE_PROTOCOL_VERSION, normalizePairCode, type SystemInfo } from "@taskflow/shared";
import {
    markRevoked,
    pairingId,
    removeMachine,
    renameMachine,
    upsertMachine,
    type MachineList,
    type SavedMachine,
} from "./machines";

/** "reconnecting" (or a first "connecting") this long becomes "unreachable". */
export const UNREACHABLE_AFTER_MS = 8_000;

/** The parts of `MobileClient` the controller uses, so tests can pass a fake. */
export type ConnectionClient = Pick<
    MobileClient,
    | "connect"
    | "close"
    | "retry"
    | "getStatus"
    | "onStatusChange"
    | "sendRequest"
    | "subscribeEvents"
    | "onReconnect"
    | "logout"
>;

export type ConnectionState =
    /** Reading the saved machines; nothing to show yet. */
    | { kind: "starting" }
    | { kind: "no-machines" }
    | { kind: "connecting"; machine: SavedMachine }
    | {
          kind: "connected";
          machine: SavedMachine;
          client: ConnectionClient;
          updateSuggested: boolean;
      }
    /** Also when the very first connect hangs. */
    | {
          kind: "unreachable";
          machine: SavedMachine;
          client: ConnectionClient;
          /** "Try again" is dialling; cleared when it fails for another 8 s. */
          retrying: boolean;
      }
    | { kind: "revoked"; machine: SavedMachine }
    | {
          kind: "incompatible";
          machine: SavedMachine;
          verdict: "app-outdated" | "backend-outdated";
      };

/** What the machine said about itself in the last accepted handshake. */
export interface MachineFacts {
    /** Its `process.platform`; empty before the first handshake. */
    platform: string;
    /** This app can open terminals there. */
    terminalsSupported: boolean;
}

const NO_FACTS: MachineFacts = { platform: "", terminalsSupported: false };

export type PairResult = { ok: true } | { ok: false; message: string };

/**
 * `removed-not-signed-out`: forgotten here, but the machine couldn't be reached to revoke the
 * token, so it still lists this device until removed in its Settings → Mobile Access.
 */
export type RemoveResult = "removed" | "removed-not-signed-out" | "save-failed";

export interface ConnectionController {
    getState(): ConnectionState;
    getMachines(): SavedMachine[];
    /**
     * 0 while the connection's gate is closed (no live client, or a handshake is pending);
     * otherwise a number that is new for every gate opening, so work tied to one ready socket
     * (an SDK visit) can run again after a reconnect.
     */
    getReadyEpoch(): number;
    /**
     * Chat media facts of the live connection: set by every accepted handshake (same object
     * while the facts don't change), null before the first one and after a switch or reset.
     */
    getMedia(): SdkSessionMedia | null;
    /** Set and reset together with the media facts; the same object while nothing changes. */
    getMachineFacts(): MachineFacts;
    /** Called on every state change and every change to the machine list. */
    subscribe(listener: (s: ConnectionState) => void): () => void;
    /** Loads the list and connects to `lastUsedId` (or the first machine). */
    init(): Promise<void>;
    /**
     * A second call with the same normalised origin and code while one is in flight returns
     * the same promise: the camera reports one QR many times, and the backend spends the code
     * on the first exchange.
     */
    pair(origin: string, code: string): Promise<PairResult>;
    /**
     * The owner left the pairing screen: a pairing in flight won't switch machines. A reply
     * that comes after this is signed out; one already being saved stays in the list. Does
     * nothing when no pairing is in flight.
     */
    cancelPair(): void;
    switchTo(id: string): Promise<void>;
    /**
     * Forgets the machine and signs this device out of it. `save-failed`: the Keychain write
     * failed and the entry is back in the list, so the owner can try again.
     */
    remove(id: string): Promise<RemoveResult>;
    /** Redials within the same client: stores, drafts and routes stay. */
    retry(): void;
    /** Closes the live client without touching the stores (provider unmount); `init()` reconnects. */
    dispose(): void;
}

export interface ConnectionScope {
    machine: SavedMachine;
    client: ConnectionClient;
    /** False the moment a switch, remove or revoke begins (before close()). */
    isCurrent: () => boolean;
    /** `mobileBackendId("<machine id>:<generation>")`: A → B → A gets a fresh session-store key. */
    backendId: string;
    /** The gated transport every feature uses; never the raw client. */
    transport: SdkTransport;
}

export interface ConnectionControllerDeps {
    load: () => Promise<MachineList>;
    save: (list: MachineList) => Promise<void>;
    createClient: (target: MobileTarget, onUnauthorized: () => void) => ConnectionClient;
    exchange: (origin: string, code: string) => Promise<PairExchangeResult>;
    /** Runs before `client.connect()`: event and reconnect wiring. Returns detach. */
    attach: (scope: ConnectionScope) => () => void;
    /** `SYSTEM_INFO` only: nothing else is sent before the protocol check. */
    handshake: (scope: ConnectionScope) => Promise<SystemInfo>;
    /** Stores and theme, after the check passes; again on every reconnect. */
    loadData: (scope: ConnectionScope) => Promise<void>;
    /** Machine stores, session-store backend, alerts, selection, open sheets and routes. */
    resetStores: () => void;
    /** The machine was removed for good; runs after its connection is gone. */
    forgetMachine: (id: string) => void;
    /** The saved machines were read. Runs once, with the public IDs of their pairings. */
    keepPairings: (devices: string[]) => void;
    /** The pairing with this public ID is over for good; its connection is gone already. */
    forgetPairing: (device: string) => void;
    now: () => number;
    schedule: (run: () => void, delayMs: number) => () => void;
}

const CODE_FAILED = "That code didn't work. Codes last 5 minutes and work once.";
const TOO_MANY = "Too many tries. Wait a minute and try again.";
const NOT_READY = "not ready";
const READ_FAILED = "This device couldn't read its saved machines. Unlock it and try again.";
const SAVE_FAILED =
    "Paired, but this device couldn't save it. Unlock it, then get a new code and pair again.";

/** `https://studio.tail1234.ts.net` → `studio`; anything else keeps `host[:port]`. */
export function machineLabelFromOrigin(origin: string): string {
    const authority = origin.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/\/+$/, "");
    if (/\.ts\.net$/i.test(authority)) return authority.split(".")[0] ?? authority;
    return authority;
}

function pairFailureMessage(result: Extract<PairExchangeResult, { ok: false }>, origin: string) {
    if (result.status === 429) return TOO_MANY;
    if (result.status === 0) {
        return `Can't reach ${machineLabelFromOrigin(origin)}. Check that Tailscale is connected and that the machine is awake.`;
    }
    if (result.status >= 300 && result.status < 500) return CODE_FAILED;
    return result.error;
}

interface LiveConnection {
    generation: number;
    machine: SavedMachine;
    client: ConnectionClient;
    scope: ConnectionScope;
    detach: () => void;
    unsubscribe: Array<() => void>;
    gateOpen: boolean;
    gateRun: number;
    everOpened: boolean;
    loaded: boolean;
    updateSuggested: boolean;
    /** A new pairing: take the label from `SYSTEM_INFO.hostname` on the first handshake. */
    labelFromHost: boolean;
    reconnectHandlers: Set<() => void>;
    cancelUnreachable: (() => void) | null;
    /** The gate run whose first load finished while the client was probing a long wake. */
    readyOnConnected: number | null;
}

export function createConnectionController(deps: ConnectionControllerDeps): ConnectionController {
    let list: MachineList = { machines: [], lastUsedId: null };
    let state: ConnectionState = { kind: "starting" };
    let live: LiveConnection | null = null;
    let generation = 0;
    let initEpoch = 0;
    /** Bumped by pair, switch and remove, so an older intent's late result is dropped. */
    let intent = 0;
    let saveQueue: Promise<void> = Promise.resolve();
    let loading: Promise<boolean> | null = null;
    const inflightPairs = new Map<string, Promise<PairResult>>();
    /** The pairing being saved: its machine, and what that was before. Null for a new machine. */
    let savingPair: { id: string; before: SavedMachine | null } | null = null;
    let pairSave: Promise<unknown> = Promise.resolve();
    const listeners = new Set<(s: ConnectionState) => void>();
    let gateOpenings = 0;
    let readyEpoch = 0;
    let media: SdkSessionMedia | null = null;
    let facts = NO_FACTS;

    function notify(): void {
        for (const listener of listeners) listener(state);
    }

    function setState(next: ConnectionState): void {
        state = next;
        notify();
    }

    /** Writes go through one serial queue, in call order. Resolves false if this write failed. */
    function persist(): Promise<boolean> {
        const snapshot = list;
        const write = saveQueue
            .then(() => deps.save(snapshot))
            .then(
                () => true,
                (err: unknown) => {
                    console.warn("[taskflow] couldn't save machines", err);
                    return false;
                },
            );
        saveQueue = write.then(() => {});
        notify();
        return write;
    }

    /**
     * Loads the stored list; every action that edits the list waits for it. A failed read is
     * retried by the next action, and nothing is saved over a list that was never read.
     */
    function ensureLoaded(): Promise<boolean> {
        loading ??= deps.load().then(
            (loaded) => {
                list = loaded;
                deps.keepPairings(loaded.machines.flatMap(({ token }) => pairingId(token) ?? []));
                notify();
                return true;
            },
            (err: unknown) => {
                console.warn("[taskflow] couldn't load machines", err);
                loading = null;
                return false;
            },
        );
        return loading;
    }

    function forgetPairings(...tokens: (string | null)[]): void {
        const devices = tokens.flatMap((token) => pairingId(token) ?? []);
        for (const device of new Set(devices)) deps.forgetPairing(device);
    }

    function shownMachineId(): string | null {
        return "machine" in state ? state.machine.id : null;
    }

    function findMachine(id: string): SavedMachine | undefined {
        return list.machines.find((m) => m.id === id);
    }

    function connectedState(l: LiveConnection): ConnectionState {
        return {
            kind: "connected",
            machine: l.machine,
            client: l.client,
            updateSuggested: l.updateSuggested,
        };
    }

    function stopUnreachableTimer(l: LiveConnection): void {
        l.cancelUnreachable?.();
        l.cancelUnreachable = null;
    }

    function startUnreachableTimer(l: LiveConnection): void {
        if (l.cancelUnreachable) return;
        l.cancelUnreachable = deps.schedule(() => {
            l.cancelUnreachable = null;
            // Not just the socket: a check that never passed is unreachable too.
            if (live !== l || (l.client.getStatus() === "connected" && l.gateOpen)) return;
            setState({
                kind: "unreachable",
                machine: l.machine,
                client: l.client,
                retrying: false,
            });
        }, UNREACHABLE_AFTER_MS);
    }

    function setMedia(next: SdkSessionMedia | null): void {
        if (
            media === next ||
            (media &&
                next &&
                media.origin === next.origin &&
                media.readSupported === next.readSupported &&
                media.attachmentsSupported === next.attachmentsSupported &&
                media.htmlRenderSupported === next.htmlRenderSupported)
        ) {
            return;
        }
        media = next;
        notify();
    }

    function setFacts(next: MachineFacts): void {
        if (
            facts.platform === next.platform &&
            facts.terminalsSupported === next.terminalsSupported
        ) {
            return;
        }
        facts = next;
        notify();
    }

    function setReadyEpoch(next: number): void {
        if (readyEpoch === next) return;
        readyEpoch = next;
        notify();
    }

    /**
     * Detach, bump the generation, close, then reset the stores, in that order. Detach runs while
     * the transport is still current so its draft discards go out on the open client; anything
     * after it finds the transport shut.
     */
    function teardown(): void {
        const l = live;
        if (!l) return;
        l.detach();
        live = null;
        setReadyEpoch(0);
        setMedia(null);
        setFacts(NO_FACTS);
        generation += 1;
        stopUnreachableTimer(l);
        for (const off of l.unsubscribe) off();
        l.client.close();
        deps.resetStores();
    }

    function finishFirstLoad(l: LiveConnection): void {
        l.readyOnConnected = null;
        l.loaded = true;
        setState(connectedState(l));
    }

    /** `reopened`: a later socket of this connection (not its first open). */
    async function runGate(l: LiveConnection, reopened = false): Promise<void> {
        const run = ++l.gateRun;
        l.gateOpen = false;
        setReadyEpoch(0);
        l.readyOnConnected = null;
        startUnreachableTimer(l);
        const stale = () => live !== l || run !== l.gateRun;
        let info: SystemInfo;
        try {
            info = await deps.handshake(l.scope);
        } catch {
            // The socket dropped mid-handshake; the next open runs the gate again.
            return;
        }
        if (stale()) return;

        const verdict = checkMobileProtocol(info, MOBILE_PROTOCOL_VERSION);
        if (verdict === "app-outdated" || verdict === "backend-outdated") {
            const machine = l.machine;
            teardown();
            setState({ kind: "incompatible", machine, verdict });
            return;
        }

        l.gateOpen = true;
        setMedia({
            origin: l.machine.origin,
            readSupported: info.media !== undefined,
            attachmentsSupported: info.media?.attachments === true,
            htmlRenderSupported: info.media?.htmlRender === true,
        });
        setFacts({
            platform: info.os ?? "",
            terminalsSupported: info.terminals !== undefined,
        });
        setReadyEpoch(++gateOpenings);
        stopUnreachableTimer(l);
        l.updateSuggested = verdict === "update-suggested";
        if (l.labelFromHost) {
            l.labelFromHost = false;
            const hostname = info.hostname?.trim();
            if (hostname) {
                list = renameMachine(list, l.machine.id, hostname);
                l.machine = findMachine(l.machine.id) ?? l.machine;
                l.scope.machine = l.machine;
                void persist();
            }
        }

        if (!l.loaded) {
            // The socket dropped during the first load: views that subscribed meanwhile (the
            // sidebar can show sessions early) still need their reconnect.
            if (reopened) for (const handler of [...l.reconnectHandlers]) handler();
            try {
                await deps.loadData(l.scope);
            } catch (err) {
                console.warn("[taskflow] loading the machine's data failed", err);
            }
            if (stale()) return;
            if (l.client.getStatus() !== "connected") {
                // Either a long-wake probe on the same socket (it returns to connected without
                // a reopen) or a dropped socket (its reopen starts a new gate run). Finish when
                // connected comes back, unless a new run started by then.
                l.readyOnConnected = run;
                return;
            }
            finishFirstLoad(l);
            return;
        }

        setState(connectedState(l));
        for (const handler of [...l.reconnectHandlers]) handler();
        void deps.loadData(l.scope).catch((err: unknown) => {
            console.warn("[taskflow] reloading the machine's data failed", err);
        });
    }

    function onUnauthorized(gen: number): void {
        const l = live;
        if (!l || l.generation !== gen) return;
        const machine = l.machine;
        teardown();
        forgetPairings(machine.token);
        // Only the rejected token: a re-pair may already have saved a new one on this entry.
        const saved = findMachine(machine.id);
        if (saved && saved.token === machine.token) {
            list = markRevoked(list, machine.id);
            void persist();
        }
        setState({ kind: "revoked", machine: { ...machine, token: null } });
    }

    function startConnection(machine: SavedMachine, opts: { labelFromHost?: boolean } = {}): void {
        if (machine.token === null) {
            setState({ kind: "revoked", machine });
            return;
        }
        const gen = ++generation;
        const client = deps.createClient({ origin: machine.origin, token: machine.token }, () =>
            onUnauthorized(gen),
        );
        const reconnectHandlers = new Set<() => void>();
        const isCurrent = () => generation === gen && live?.generation === gen;
        const transport: SdkTransport = {
            sendRequest<TRes>(type: string, payload: unknown, timeoutMs?: number): Promise<TRes> {
                if (!isCurrent() || !l.gateOpen)
                    return Promise.reject(new ConnectionLostError(NOT_READY));
                return client.sendRequest<TRes>(type, payload, timeoutMs);
            },
            subscribeEvents(handler) {
                return client.subscribeEvents((event) => {
                    if (isCurrent()) handler(event);
                });
            },
            onReconnect(handler) {
                reconnectHandlers.add(handler);
                return () => {
                    reconnectHandlers.delete(handler);
                };
            },
        };
        const scope: ConnectionScope = {
            machine,
            client,
            isCurrent,
            backendId: mobileBackendId(`${machine.id}:${gen}`),
            transport,
        };
        const l: LiveConnection = {
            generation: gen,
            machine,
            client,
            scope,
            detach: () => {},
            unsubscribe: [],
            gateOpen: false,
            gateRun: 0,
            everOpened: false,
            loaded: false,
            updateSuggested: false,
            labelFromHost: opts.labelFromHost ?? false,
            reconnectHandlers,
            cancelUnreachable: null,
            readyOnConnected: null,
        };
        live = l;
        setState({ kind: "connecting", machine });

        l.detach = deps.attach(scope);
        if (live !== l) return; // attach tore it down (it shouldn't, but stay safe)
        l.unsubscribe.push(
            client.onStatusChange((status) => {
                if (live !== l) return;
                if (status === "connected") {
                    // The timer keeps running until the protocol check on this socket passes.
                    if (l.gateOpen) stopUnreachableTimer(l);
                    // Only a passed handshake moves the state to connected (runGate).
                    if (!l.everOpened) {
                        l.everOpened = true;
                        void runGate(l);
                    } else {
                        // Back to connected on the same socket (a long-wake probe answered) or on
                        // a new one (onReconnect fires right after this and bumps gateRun).
                        // Decide once that has had its chance; a new socket goes through the gate.
                        const run = l.gateRun;
                        void Promise.resolve().then(() => {
                            if (live !== l || l.gateRun !== run) return;
                            if (l.client.getStatus() !== "connected") return;
                            if (l.readyOnConnected === run) finishFirstLoad(l);
                            else if (l.gateOpen && l.loaded && state.kind === "unreachable") {
                                setState(connectedState(l));
                            }
                        });
                    }
                } else if (status === "connecting" || status === "reconnecting") {
                    startUnreachableTimer(l);
                }
            }),
            client.onReconnect(() => {
                if (live !== l) return;
                void runGate(l, true);
            }),
        );
        startUnreachableTimer(l);
        client.connect();
    }

    /** Moves off a machine that is no longer in the list, unless something else is live. */
    function leaveMissingMachine(): void {
        const shownId = shownMachineId();
        if (live || shownId === null || findMachine(shownId)) return;
        const fallback = list.machines.find((m) => m.id === list.lastUsedId) ?? list.machines[0];
        if (!fallback) {
            setState({ kind: "no-machines" });
            return;
        }
        if (list.lastUsedId !== fallback.id) {
            list = { ...list, lastUsedId: fallback.id };
            void persist();
        }
        startConnection(fallback);
    }

    /** Best-effort revocation of a token this device no longer keeps. True when confirmed. */
    async function signOut(origin: string, token: string | null): Promise<boolean> {
        if (token === null) return true;
        try {
            return await deps.createClient({ origin, token }, () => {}).logout();
        } catch {
            return false;
        }
    }

    return {
        getState: () => state,
        getMachines: () => list.machines,
        getReadyEpoch: () => readyEpoch,
        getMedia: () => media,
        getMachineFacts: () => facts,

        subscribe(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },

        async init() {
            const myEpoch = initEpoch;
            if (!(await ensureLoaded())) {
                if (initEpoch !== myEpoch) return;
                setState({ kind: "no-machines" });
                return;
            }
            if (initEpoch !== myEpoch) return;
            // Already connected (a pairing finished while the list loaded, or a re-init).
            if (live) return;
            const machine = list.machines.find((m) => m.id === list.lastUsedId) ?? list.machines[0];
            if (!machine) {
                setState({ kind: "no-machines" });
                return;
            }
            if (list.lastUsedId !== machine.id) {
                list = { ...list, lastUsedId: machine.id };
                void persist();
            }
            startConnection(machine);
        },

        pair(origin, rawCode) {
            const code = normalizePairCode(rawCode);
            if (!code) return Promise.resolve({ ok: false, message: CODE_FAILED });
            const key = `${origin}|${code}`;
            const inflight = inflightPairs.get(key);
            if (inflight) return inflight;

            const myIntent = ++intent;
            const run = (async (): Promise<PairResult> => {
                // Read the list before spending the code, so a save can't overwrite it.
                if (!(await ensureLoaded())) return { ok: false, message: READ_FAILED };
                const result = await deps.exchange(origin, code);
                // An earlier pairing is undone first, so this one doesn't build on it.
                await pairSave;
                if (myIntent !== intent) {
                    // The code is spent; don't leave a session behind on the machine.
                    if (result.ok) void signOut(origin, result.token);
                    return { ok: false, message: "Pairing was cancelled." };
                }
                if (!result.ok) return { ok: false, message: pairFailureMessage(result, origin) };

                const existing = list.machines.find((m) => m.origin === origin);
                const before = list;
                list = upsertMachine(list, {
                    label: existing?.label ?? machineLabelFromOrigin(origin),
                    origin,
                    token: result.token,
                    pairedAt: new Date(deps.now()).toISOString(),
                });
                const machine = list.machines.find((m) => m.origin === origin);
                if (!machine) return { ok: false, message: CODE_FAILED };
                list = { ...list, lastUsedId: machine.id };
                // Puts the list back as it was before this pairing and signs its token out.
                const rollBack = () => {
                    list = {
                        machines: existing
                            ? list.machines.map((m) => (m.id === existing.id ? existing : m))
                            : list.machines.filter((m) => m.id !== machine.id),
                        // A switch made meanwhile keeps its choice.
                        lastUsedId:
                            list.lastUsedId === machine.id ? before.lastUsedId : list.lastUsedId,
                    };
                    void persist();
                    // The owner may have opened the machine while the token was being saved.
                    if (live?.machine.token === result.token) {
                        teardown();
                        const earlier = findMachine(machine.id);
                        if (earlier) startConnection(earlier);
                        else leaveMissingMachine();
                    }
                    void signOut(origin, result.token);
                    forgetPairings(result.token);
                };
                savingPair = { id: machine.id, before: existing ?? null };
                const saving = persist();
                pairSave = saving;
                const isSaved = await saving;
                savingPair = null;
                // The code is spent: report a lost token now rather than on the next launch.
                if (!isSaved) {
                    // A later write may already have saved the token: write the list again.
                    rollBack();
                    return { ok: false, message: SAVE_FAILED };
                }
                if (myIntent !== intent) {
                    // Saved, but the owner moved on: undo it, so no later launch starts on it.
                    rollBack();
                    return { ok: false, message: "Pairing was cancelled." };
                }
                teardown();
                startConnection(machine, { labelFromHost: !existing });
                // The backend keeps a session per exchange: retire the replaced token too.
                if (existing?.token && existing.token !== result.token) {
                    void signOut(origin, existing.token);
                    forgetPairings(existing.token);
                }
                return { ok: true };
            })().finally(() => {
                inflightPairs.delete(key);
            });
            inflightPairs.set(key, run);
            return run;
        },

        cancelPair() {
            if (inflightPairs.size > 0) intent += 1;
        },

        async switchTo(id) {
            const myIntent = ++intent;
            if (!(await ensureLoaded()) || myIntent !== intent) return;
            const machine = findMachine(id);
            if (!machine) return;
            if (
                live?.machine.id === id &&
                (state.kind === "connecting" ||
                    state.kind === "connected" ||
                    state.kind === "unreachable")
            ) {
                return;
            }
            teardown();
            list = { ...list, lastUsedId: id };
            void persist();
            startConnection(machine);
        },

        async remove(id) {
            intent += 1;
            if (!(await ensureLoaded())) return "save-failed";
            const saved = findMachine(id);
            if (!saved) return "removed";
            // A pairing still being saved is undone and ends its own token, not the one before.
            const undone = savingPair?.id === id ? savingPair : null;
            const machine = undone?.before ?? saved;
            const shown = shownMachineId() === id;

            // Commit the removal and the fallback choice in one write before anything else
            // changes; while it runs the machine is already off the list, so it can't be chosen.
            const lastUsedBefore = list.lastUsedId;
            list = removeMachine(list, id);
            const next = shown ? list.machines[0] : undefined;
            if (next) list = { ...list, lastUsedId: next.id };
            if (!(await persist())) {
                // Undoing the pairing wrote the list without it.
                if (undone && !undone.before) return "removed";
                // Put back only this machine; a later removal's write may already have
                // committed without it, so write the list again.
                if (!findMachine(id)) {
                    const lastUsedId =
                        list.lastUsedId === (next?.id ?? null) ? lastUsedBefore : list.lastUsedId;
                    list = { machines: [...list.machines, machine], lastUsedId };
                    void persist();
                }
                return "save-failed";
            }

            let signingOut: Promise<boolean>;
            const l = live;
            if (l && l.machine.id === id) {
                // First, as in teardown: the draft discards go out before the transport shuts.
                l.detach();
                live = null;
                setReadyEpoch(0);
                setMedia(null);
                setFacts(NO_FACTS);
                generation += 1;
                stopUnreachableTimer(l);
                for (const off of l.unsubscribe) off();
                // logout() disconnects at once; reset before awaiting it, so a machine the
                // owner switches to during a slow sign-out keeps its stores.
                const liveToken = l.machine.token;
                signingOut = l.client.logout();
                l.client.close();
                deps.resetStores();
                // A re-pair may have saved a newer token than the live client holds.
                if (machine.token !== liveToken) {
                    const both = Promise.all([signingOut, signOut(machine.origin, machine.token)]);
                    signingOut = both.then(([a, b]) => a && b);
                }
            } else {
                signingOut = signOut(machine.origin, machine.token);
            }
            deps.forgetMachine(id);
            forgetPairings(machine.token, l?.machine.id === id ? l.machine.token : null);

            // Reconcile with whatever is current now: an overlapping action may have changed
            // the list, but Home must never stay on a machine that is gone.
            leaveMissingMachine();
            const confirmed = await signingOut.catch(() => false);
            return confirmed ? "removed" : "removed-not-signed-out";
        },

        retry() {
            if (state.kind === "incompatible") {
                const machine = findMachine(state.machine.id) ?? state.machine;
                startConnection(machine);
                return;
            }
            const l = live;
            if (!l) return;
            if (state.kind === "unreachable") setState({ ...state, retrying: true });
            stopUnreachableTimer(l);
            startUnreachableTimer(l);
            l.client.retry();
        },

        dispose() {
            initEpoch += 1;
            const l = live;
            if (!l) return;
            // First, as in teardown: the draft discards go out before the transport shuts.
            l.detach();
            live = null;
            setReadyEpoch(0);
            setMedia(null);
            setFacts(NO_FACTS);
            generation += 1;
            stopUnreachableTimer(l);
            for (const off of l.unsubscribe) off();
            l.client.close();
        },
    };
}
