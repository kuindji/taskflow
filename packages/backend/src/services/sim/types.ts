import type { SimFrameFormat, SimInputMessage, SimRotation, SimTabState } from "@taskflow/shared";

export interface SimFrame {
    format: SimFrameFormat;
    rotation: SimRotation;
    geometryEpoch: number;
    width: number;
    height: number;
    data: Uint8Array;
}

export interface SimStateUpdate {
    deviceId?: string;
    width?: number;
    height?: number;
    rotation?: SimRotation;
    geometryEpoch?: number;
    error?: string;
}

export interface SimStartResult {
    deviceId: string;
    width: number;
    height: number;
    rotation: SimRotation;
}

export interface SimShutdownOptions {
    /** Absolute epoch timestamp (Date.now() + ms) by which shutdown must complete. */
    deadlineMs?: number;
}

export interface SimDriverHandle {
    onFrame(cb: (frame: SimFrame) => void): () => void;
    onStateChange(cb: (state: SimTabState, info?: SimStateUpdate) => void): () => void;
    start(): Promise<SimStartResult>;
    sendInput(msg: SimInputMessage): Promise<void>;
    shutdown(opts?: SimShutdownOptions): Promise<void>;
}

export class SimTabInputError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "SimTabInputError";
    }
}

export class SimTabNotFoundError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "SimTabNotFoundError";
    }
}

export class SimTabConflictError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "SimTabConflictError";
    }
}

export class SimUnavailableError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "SimUnavailableError";
    }
}
