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
