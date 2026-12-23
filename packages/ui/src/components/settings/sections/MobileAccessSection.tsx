import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
    DEFAULT_TAILSCALE_SERVE_PORT,
    MSG,
    type MobileAccessSettings,
    type MobileAccessStatus,
    type MobileDeviceSummary,
    type MobileDevicesListResponse,
    type MobilePairCreateResponse,
} from "@taskflow/shared";
import {
    onEvent as registryOnEvent,
    sendRequest as registrySendRequest,
} from "@/lib/connection-registry";
import { buildQrSvgData } from "@/lib/qr-svg";
import { useLastValue } from "@/hooks/useLastValue";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { SettingInput } from "@/components/settings/SettingInput";
import { PushKeyRow } from "./PushKeyRow";
import { SettingRow } from "./SettingRow";

export interface MobileAccessTransport {
    sendRequest: <T>(backendId: string, type: string, payload?: unknown) => Promise<T>;
    onEvent: (type: string, handler: (payload: unknown, backendId: string) => void) => () => void;
}

const DEFAULT_TRANSPORT: MobileAccessTransport = {
    sendRequest: registrySendRequest,
    onEvent: registryOnEvent,
};

const DEFAULT_NOW = () => Date.now();

export interface MobileAccessSectionProps {
    backendId: string | null;
    settings: MobileAccessSettings;
    onUpdate: (partial: Partial<MobileAccessSettings>) => void;
    transport?: MobileAccessTransport;
    now?: () => number;
}

function formatCountdown(remainingMs: number): string {
    const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/** The machine address a phone user types: the `host` the pairing link carries, without its scheme. */
function pairingHost(url: string): string | null {
    try {
        const host = new URL(url).searchParams.get("host");
        return host ? new URL(host).host : null;
    } catch {
        return null;
    }
}

function formatLastSeen(iso: string): string {
    const parsed = new Date(iso);
    if (Number.isNaN(parsed.getTime())) return iso;
    return parsed.toLocaleString();
}

export function MobileAccessSection({
    backendId,
    settings,
    onUpdate,
    transport = DEFAULT_TRANSPORT,
    now = DEFAULT_NOW,
}: MobileAccessSectionProps) {
    const [status, setStatus] = useState<MobileAccessStatus | null>(null);
    const [devices, setDevices] = useState<MobileDeviceSummary[]>([]);
    const [portDraft, setPortDraft] = useState(String(settings.tailscalePort));
    const [portError, setPortError] = useState<string | null>(null);
    const [pairing, setPairing] = useState<MobilePairCreateResponse | null>(null);
    const shownPairing = useLastValue(pairing);
    const [pairingBusy, setPairingBusy] = useState(false);
    const [pairError, setPairError] = useState<string | null>(null);
    const [revokeError, setRevokeError] = useState<string | null>(null);
    const [revokingId, setRevokingId] = useState<string | null>(null);
    const [revokingAll, setRevokingAll] = useState(false);
    const [tickNow, setTickNow] = useState(() => now());
    const activeBackendRef = useRef<string | null>(backendId);

    useEffect(() => {
        activeBackendRef.current = backendId;
        return () => {
            activeBackendRef.current = null;
        };
    }, [backendId]);

    useEffect(() => {
        setPortDraft(String(settings.tailscalePort));
        setPortError(null);
    }, [settings.tailscalePort]);

    const refreshDevices = useCallback(async () => {
        if (!backendId) return;
        const targetBackendId = backendId;
        try {
            const res = await transport.sendRequest<MobileDevicesListResponse>(
                targetBackendId,
                MSG.MOBILE_DEVICES_LIST,
                {},
            );
            if (activeBackendRef.current === targetBackendId) {
                setDevices(res.devices);
            }
        } catch {
            // Keep prior list on transient error
        }
    }, [backendId, transport]);

    useEffect(() => {
        if (!backendId) {
            setStatus(null);
            setDevices([]);
            return;
        }
        let cancelled = false;
        void transport
            .sendRequest<MobileAccessStatus>(backendId, MSG.MOBILE_STATUS, {})
            .then((next) => {
                if (!cancelled) setStatus(next);
            })
            .catch(() => {});
        void refreshDevices();

        const unsubscribe = transport.onEvent(
            MSG.MOBILE_STATUS_CHANGED,
            (payload, eventBackend) => {
                if (eventBackend !== backendId) return;
                setStatus(payload as MobileAccessStatus);
            },
        );
        return () => {
            cancelled = true;
            unsubscribe();
        };
    }, [backendId, refreshDevices, transport]);

    useEffect(() => {
        if (!pairing) return;
        setTickNow(now());
        const timer = setInterval(() => {
            setTickNow(now());
        }, 1000);
        return () => clearInterval(timer);
    }, [pairing, now]);

    const commitPort = useCallback(() => {
        const trimmed = portDraft.trim();
        const parsed = Number(trimmed);
        if (!/^\d+$/.test(trimmed) || !Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
            setPortError("Enter a port between 1 and 65535.");
            return;
        }
        setPortError(null);
        if (parsed !== settings.tailscalePort) {
            onUpdate({ tailscalePort: parsed });
        }
    }, [portDraft, settings.tailscalePort, onUpdate]);

    const handleCreatePairing = useCallback(async () => {
        if (!backendId) return;
        const targetBackendId = backendId;
        setPairingBusy(true);
        setPairError(null);
        try {
            const created = await transport.sendRequest<MobilePairCreateResponse>(
                targetBackendId,
                MSG.MOBILE_PAIR_CREATE,
                {},
            );
            if (activeBackendRef.current === targetBackendId) {
                setPairing(created);
                setTickNow(now());
            }
        } catch (err) {
            if (activeBackendRef.current === targetBackendId) {
                setPairError(err instanceof Error ? err.message : "Failed to create pairing code");
            }
        } finally {
            if (activeBackendRef.current === targetBackendId) {
                setPairingBusy(false);
            }
        }
    }, [backendId, now, transport]);

    const handleRevokeDevice = useCallback(
        async (id: string) => {
            if (!backendId) return;
            const targetBackendId = backendId;
            setRevokingId(id);
            setRevokeError(null);
            try {
                await transport.sendRequest(targetBackendId, MSG.MOBILE_DEVICE_REVOKE, { id });
                await refreshDevices();
            } catch (err) {
                if (activeBackendRef.current === targetBackendId) {
                    setRevokeError(err instanceof Error ? err.message : "Failed to revoke device");
                }
            } finally {
                if (activeBackendRef.current === targetBackendId) {
                    setRevokingId(null);
                }
            }
        },
        [backendId, refreshDevices, transport],
    );

    const handleRevokeAll = useCallback(async () => {
        if (!backendId) return;
        const targetBackendId = backendId;
        setRevokingAll(true);
        setRevokeError(null);
        try {
            await transport.sendRequest(targetBackendId, MSG.MOBILE_DEVICES_REVOKE_ALL, {});
            await refreshDevices();
        } catch (err) {
            if (activeBackendRef.current === targetBackendId) {
                setRevokeError(err instanceof Error ? err.message : "Failed to revoke devices");
            }
        } finally {
            if (activeBackendRef.current === targetBackendId) {
                setRevokingAll(false);
            }
        }
    }, [backendId, refreshDevices, transport]);

    const qrData = useMemo(
        () =>
            shownPairing ? buildQrSvgData(shownPairing.url, { level: "M", marginSize: 2 }) : null,
        [shownPairing],
    );

    const pairingRemainingMs = shownPairing ? Date.parse(shownPairing.expiresAt) - tickNow : 0;
    const pairingExpired = shownPairing !== null && pairingRemainingMs <= 0;
    const isActive = status?.state === "active";

    return (
        <div className="flex flex-col gap-3">
            <SettingRow
                label="Enable Mobile Companion (Tailscale HTTPS)"
                hint="Expose this Taskflow backend over Tailscale Serve HTTPS for your phone"
                className="h-7">
                <div className="flex items-center gap-2.5">
                    <Switch
                        id="mobile-access-enabled"
                        checked={settings.enabled}
                        onCheckedChange={(enabled: boolean) => onUpdate({ enabled })}
                    />
                    <Label htmlFor="mobile-access-enabled" className="cursor-pointer">
                        {settings.enabled ? "Enabled" : "Disabled"}
                    </Label>
                </div>
            </SettingRow>

            <SettingRow
                label="Tailscale HTTPS Port"
                hint={
                    status?.diagnostic === "port-conflict"
                        ? "Port conflict detected. Try 8443 if another service uses 443."
                        : "Default 443. Use 8443 if another app already holds port 443."
                }>
                <div className="flex flex-col items-end gap-1">
                    <div className="flex items-center gap-1.5">
                        <SettingInput
                            id="mobile-tailscale-port"
                            aria-label="Tailscale HTTPS Port"
                            inputMode="numeric"
                            className="w-[100px] text-right font-mono"
                            placeholder={String(DEFAULT_TAILSCALE_SERVE_PORT)}
                            value={portDraft}
                            onChange={(e) => {
                                setPortDraft(e.target.value);
                                setPortError(null);
                            }}
                            onBlur={commitPort}
                            onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                    e.preventDefault();
                                    commitPort();
                                }
                            }}
                        />
                    </div>
                    {portError && <p className="text-destructive text-[11px]">{portError}</p>}
                </div>
            </SettingRow>

            {/* Live Tailscale status banner */}
            <div
                role="status"
                className={`rounded-md border px-3 py-2 text-[12px] ${
                    status?.state === "active"
                        ? "text-foreground border-emerald-500/30 bg-emerald-500/10"
                        : status?.state === "error"
                          ? "border-destructive/40 bg-destructive/10 text-destructive"
                          : "border-border bg-muted/40 text-muted-foreground"
                }`}>
                {status?.state === "active" && status.origin ? (
                    <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                            <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-emerald-500" />
                            <span className="truncate font-mono text-[12px]">{status.origin}</span>
                        </div>
                        <CopyButton value={status.origin} tooltip="Copy address" />
                    </div>
                ) : status?.state === "starting" ? (
                    <span>Configuring Tailscale HTTPS…</span>
                ) : status?.state === "error" ? (
                    <div className="flex flex-col gap-1">
                        <span>{status.message ?? "Tailscale HTTPS setup failed."}</span>
                        {status.diagnostic === "port-conflict" && (
                            <span className="text-muted-foreground text-[11px]">
                                Tip: another app may hold this port. Try port 8443.
                            </span>
                        )}
                    </div>
                ) : (
                    <span>Mobile Companion is disabled.</span>
                )}
            </div>

            <SettingRow
                label="Device Pairing"
                hint="Generate a one-time QR code and link valid for 5 minutes">
                <Button
                    variant="outline"
                    size="sm"
                    disabled={!backendId || !isActive || pairingBusy}
                    onClick={() => void handleCreatePairing()}>
                    Pair Mobile Device
                </Button>
            </SettingRow>
            {pairError && <p className="text-destructive text-[12px]">{pairError}</p>}

            {/* Paired Devices list */}
            <div className="border-border flex flex-col gap-2 rounded-md border p-3">
                <div className="flex items-center justify-between">
                    <span className="text-foreground text-[13px] font-medium">Paired Devices</span>
                    {devices.length > 0 && (
                        <Button
                            variant="destructive"
                            size="xs"
                            disabled={revokingAll}
                            onClick={() => void handleRevokeAll()}>
                            Revoke All
                        </Button>
                    )}
                </div>

                {revokeError && <p className="text-destructive text-[12px]">{revokeError}</p>}

                {devices.length === 0 ? (
                    <p className="text-muted-foreground text-[12px]">
                        No mobile devices paired yet.
                    </p>
                ) : (
                    <div className="divide-border flex flex-col divide-y">
                        {devices.map((device) => (
                            <div
                                key={device.id}
                                className="flex items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
                                <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-2">
                                        <span
                                            className={`inline-block h-2 w-2 shrink-0 rounded-full ${
                                                device.connected
                                                    ? "bg-emerald-500"
                                                    : "bg-muted-foreground/40"
                                            }`}
                                            title={device.connected ? "Connected" : "Offline"}
                                        />
                                        <span className="truncate text-[13px] font-medium">
                                            {device.deviceName}
                                        </span>
                                        <span className="text-muted-foreground text-[11px]">
                                            {device.connected ? "Connected" : "Offline"}
                                        </span>
                                    </div>
                                    <p className="text-muted-foreground mt-0.5 text-[11px]">
                                        Last seen {formatLastSeen(device.lastSeenAt)}
                                    </p>
                                </div>
                                <Button
                                    variant="outline"
                                    size="xs"
                                    disabled={revokingId === device.id || revokingAll}
                                    onClick={() => void handleRevokeDevice(device.id)}>
                                    Revoke
                                </Button>
                            </div>
                        ))}
                    </div>
                )}
            </div>

            {settings.enabled && backendId && (
                <PushKeyRow backendId={backendId} transport={transport} />
            )}

            {/* QR Pairing Modal */}
            <Dialog
                open={pairing !== null}
                onOpenChange={(open) => {
                    if (!open) {
                        setPairing(null);
                        void refreshDevices();
                    }
                }}>
                <DialogContent className="sm:max-w-sm">
                    <DialogHeader>
                        <DialogTitle>Pair Mobile Device</DialogTitle>
                        <DialogDescription>
                            Scan with the Taskflow app, or type the address and code.
                        </DialogDescription>
                    </DialogHeader>

                    {shownPairing && qrData && (
                        <div className="flex flex-col items-center gap-3 py-2">
                            <div className="rounded-lg border bg-white p-3">
                                <svg
                                    xmlns="http://www.w3.org/2000/svg"
                                    viewBox={`0 0 ${qrData.viewBoxSize} ${qrData.viewBoxSize}`}
                                    width={200}
                                    height={200}
                                    shapeRendering="crispEdges"
                                    role="img"
                                    aria-label="Mobile pairing QR code">
                                    <title>Mobile pairing QR code</title>
                                    <rect
                                        width={qrData.viewBoxSize}
                                        height={qrData.viewBoxSize}
                                        fill="#ffffff"
                                    />
                                    <path d={qrData.pathData} fill="#000000" />
                                </svg>
                            </div>

                            <div className="text-ansi-comment text-xs">
                                {pairingExpired ? (
                                    <span className="text-destructive-text font-medium">
                                        Pairing code expired
                                    </span>
                                ) : (
                                    <span>Expires in {formatCountdown(pairingRemainingMs)}</span>
                                )}
                            </div>

                            <dl className="grid w-full grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1 text-xs">
                                <dt className="text-ansi-comment">Address</dt>
                                <dd className="min-w-0 text-right font-mono break-all">
                                    {pairingHost(shownPairing.url) ?? "—"}
                                </dd>
                                <dt className="text-ansi-comment">Code</dt>
                                <dd className="text-right font-mono text-[15px] font-medium tracking-wider">
                                    {`${shownPairing.code.slice(0, 4)}-${shownPairing.code.slice(4)}`}
                                </dd>
                            </dl>

                            <div className="border-foreground/11 bg-background flex w-full items-center gap-1.5 rounded-md border px-2 py-1.5">
                                <span className="min-w-0 flex-1 truncate font-mono text-[11px]">
                                    {shownPairing.url}
                                </span>
                                <CopyButton value={shownPairing.url} tooltip="Copy pairing link" />
                            </div>
                        </div>
                    )}

                    <DialogFooter>
                        {pairingExpired && (
                            <Button
                                variant="outline"
                                size="sm"
                                disabled={pairingBusy}
                                onClick={() => void handleCreatePairing()}>
                                Generate New Code
                            </Button>
                        )}
                        <Button
                            size="sm"
                            onClick={() => {
                                setPairing(null);
                                void refreshDevices();
                            }}>
                            Done
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    );
}
