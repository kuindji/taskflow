import type { TabScope } from "./tab-scope";

export type SimPlatform = "ios" | "android";
export type SimTabState = "booting" | "ready" | "error" | "closed";
export type SimRotation = 0 | 1 | 2 | 3;
export type SimTabScope = TabScope;

export interface SimTab {
    id: string;
    scope: SimTabScope;
    platform: SimPlatform;
    label: string;
    deviceName: string;
    /** iOS UDID or Android AVD name. */
    deviceTarget: string;
    /** iOS UDID or Android ADB serial (e.g. "emulator-5554"). */
    deviceId: string;
    state: SimTabState;
    error?: string;
    width: number;
    height: number;
    rotation: SimRotation;
    createdAt: string;
}

export interface SimDeviceInfo {
    platform: SimPlatform;
    /** iOS UDID or Android AVD name. */
    id: string;
    name: string;
    runtime?: string;
    state: "booted" | "shutdown";
}

export interface SimTabListResponse {
    tabs: SimTab[];
}

export interface SimTabOpenPayload {
    scope: SimTabScope;
    platform: SimPlatform;
    device: string;
    label?: string;
}

export interface SimTabClosePayload {
    id: string;
}

export type SimHardwareButton =
    | "home"
    | "back"
    | "lock"
    | "volume-up"
    | "volume-down"
    | "app-switch";

export type SimInputMessage =
    | {
          type: "touch";
          action: "down" | "move" | "up";
          x: number;
          y: number;
          geometryEpoch: number;
      }
    | {
          type: "scroll";
          x: number;
          y: number;
          deltaX: number;
          deltaY: number;
          geometryEpoch: number;
      }
    | { type: "button"; button: SimHardwareButton }
    | { type: "key"; action: "down" | "up"; code: string; key: string }
    | { type: "text"; text: string }
    | { type: "rotate"; direction: "left" | "right" };

export interface SimStreamStateEvent {
    type: "state";
    state: SimTabState;
    width: number;
    height: number;
    rotation: SimRotation;
    geometryEpoch: number;
    deviceId: string;
    error?: string;
}

export const SIM_FRAME_HEADER_BYTES = 14;
export const SIM_FRAME_FORMAT_JPEG = 0;
export const SIM_FRAME_FORMAT_PNG = 1;

export type SimFrameFormat = typeof SIM_FRAME_FORMAT_JPEG | typeof SIM_FRAME_FORMAT_PNG;

export interface SimFrameHeader {
    format: SimFrameFormat;
    rotation: SimRotation;
    geometryEpoch: number;
    width: number;
    height: number;
}

export interface DecodedSimFrame extends SimFrameHeader {
    payload: Uint8Array;
}

export function encodeSimFrame(header: SimFrameHeader, payload: Uint8Array): Uint8Array {
    const out = new Uint8Array(SIM_FRAME_HEADER_BYTES + payload.byteLength);
    const view = new DataView(out.buffer, out.byteOffset, SIM_FRAME_HEADER_BYTES);
    out[0] = header.format;
    out[1] = header.rotation;
    view.setUint32(2, header.geometryEpoch >>> 0, false);
    view.setUint32(6, header.width >>> 0, false);
    view.setUint32(10, header.height >>> 0, false);
    out.set(payload, SIM_FRAME_HEADER_BYTES);
    return out;
}

export function decodeSimFrame(bytes: Uint8Array): DecodedSimFrame | null {
    if (bytes.byteLength < SIM_FRAME_HEADER_BYTES) return null;
    const format = bytes[0];
    if (format !== SIM_FRAME_FORMAT_JPEG && format !== SIM_FRAME_FORMAT_PNG) return null;
    const rotation = bytes[1];
    if (rotation !== 0 && rotation !== 1 && rotation !== 2 && rotation !== 3) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, SIM_FRAME_HEADER_BYTES);
    return {
        format,
        rotation,
        geometryEpoch: view.getUint32(2, false),
        width: view.getUint32(6, false),
        height: view.getUint32(10, false),
        payload: bytes.subarray(SIM_FRAME_HEADER_BYTES),
    };
}
