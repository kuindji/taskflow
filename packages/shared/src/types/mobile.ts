import type { PushAddress } from "../push-relay";

export type TailscaleDiagnostic =
    | "not-installed"
    | "not-running"
    | "not-logged-in"
    | "https-disabled"
    | "permission-denied"
    | "port-conflict"
    | "probe-failed"
    | "unknown";

export interface MobileAccessStatus {
    enabled: boolean;
    state: "disabled" | "starting" | "active" | "error";
    tailscalePort: number;
    magicDnsName: string | null;
    authority: string | null;
    origin: string | null;
    diagnostic: TailscaleDiagnostic | null;
    message: string | null;
}

export interface MobilePairCreateResponse {
    code: string;
    url: string;
    expiresAt: string;
}

export interface MobileDeviceSummary {
    id: string;
    deviceName: string;
    createdAt: string;
    lastSeenAt: string;
    expiresAt: string;
    connected: boolean;
}

export interface MobileDevicesListResponse {
    devices: MobileDeviceSummary[];
}

export interface MobileDeviceRevokePayload {
    id: string;
}

/** Which alerts a phone wants, for the banner and for pushes. */
export interface PhoneAlertSettings {
    /** "Show notifications": what a chat without its own setting follows. */
    enabled: boolean;
    /** Permissions, plans and questions. */
    requests: boolean;
    /** Finished turns and agents waiting for a reply. */
    finished: boolean;
}

/** How a computer without a push key reaches a phone. */
export interface PushRelayAccess {
    /** An HTTPS origin. */
    url: string;
    ticket: string;
    /** What the notifications are encrypted with. */
    key: {
        /** 8 bytes, base64url. */
        id: string;
        /** 32 bytes, base64url. */
        secret: string;
    };
}

/** How this computer reaches a phone. */
export interface PushRegistration extends PushAddress {
    relay?: PushRelayAccess;
}

export interface MobilePushRegisterPayload {
    /** Null without the owner's permission in iOS. */
    registration: PushRegistration | null;
    alerts: PhoneAlertSettings;
}

export interface MobilePushRegisterResponse {
    /** Whether this machine has a push key. */
    key: "set" | "missing";
    /** Why the last notification for this phone failed; null once one got through. */
    lastError: string | null;
    /** How notifications get to this phone. Absent from computers older than the relay. */
    route?: "own-key" | "relay" | "none";
}

/** The key for Apple's push service. The key itself never leaves the backend. */
export type PushKeyStatus =
    /** Not macOS, so there is no Keychain. */
    | { state: "unsupported" }
    | { state: "none" }
    | { state: "set"; keyId: string; teamId: string }
    /** The Keychain is locked or refused. */
    | { state: "error"; message: string };

export interface PushKeySetPayload {
    /** Text of the `.p8` file. */
    p8: string;
    keyId: string;
    teamId: string;
}

/** What a push notification carries for the tap. Without a `sessionId` it is a test. */
export interface PushAlertData {
    /** The pairing's public ID, which the phone knows as the part of its token before the dot. */
    device: string;
    sessionId?: string;
    requestId?: string;
    outcome?: string;
}

export interface PushTestResponse {
    results: Array<{ deviceName: string; ok: boolean; message: string | null }>;
}
