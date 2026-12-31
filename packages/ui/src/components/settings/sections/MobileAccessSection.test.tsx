import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import {
    MSG,
    type MobileAccessSettings,
    type MobileAccessStatus,
    type MobileDeviceSummary,
    type MobilePairCreateResponse,
} from "@taskflow/shared";
import { TooltipProvider } from "@/components/ui/tooltip";
import { buildQrSvgData } from "@/lib/qr-svg";
import { finishGhosts, stubGhostAnimation } from "@/lib/test-exit-ghost";
import { MobileAccessSection, type MobileAccessTransport } from "./MobileAccessSection";

// @ts-expect-error react act env flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: (() => void)[] = [];

afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
    document.body.innerHTML = "";
});

function createFakeTransport(opts: {
    status: MobileAccessStatus;
    devices: MobileDeviceSummary[];
    pairResponse?: MobilePairCreateResponse;
}) {
    let devices = [...opts.devices];
    const requests: Array<{ backendId: string; type: string; payload: unknown }> = [];
    const listeners = new Map<string, Set<(payload: unknown, backendId: string) => void>>();

    const transport: MobileAccessTransport = {
        async sendRequest<T>(backendId: string, type: string, payload?: unknown): Promise<T> {
            requests.push({ backendId, type, payload });
            if (type === MSG.MOBILE_STATUS) {
                return opts.status as T;
            }
            if (type === MSG.MOBILE_DEVICES_LIST) {
                return { devices: [...devices] } as T;
            }
            if (type === MSG.MOBILE_PAIR_CREATE) {
                return (opts.pairResponse ?? {
                    code: "AB12CD34",
                    url: "taskflow://pair?host=https%3A%2F%2Fstudio.tail4c21.ts.net&code=AB12CD34",
                    expiresAt: new Date(1_700_000_000_000 + 5 * 60 * 1000).toISOString(),
                }) as T;
            }
            if (type === MSG.MOBILE_DEVICE_REVOKE) {
                const { id } = payload as { id: string };
                devices = devices.filter((d) => d.id !== id);
                return { revoked: true } as T;
            }
            if (type === MSG.MOBILE_DEVICES_REVOKE_ALL) {
                const count = devices.length;
                devices = [];
                return { revoked: count } as T;
            }
            if (type === MSG.PUSH_KEY_STATUS) {
                return { state: "none" } as T;
            }
            throw new Error(`Unexpected request: ${type}`);
        },
        onEvent(type, handler) {
            let set = listeners.get(type);
            if (!set) {
                set = new Set();
                listeners.set(type, set);
            }
            set.add(handler);
            return () => {
                set.delete(handler);
            };
        },
    };

    return {
        transport,
        requests,
        emit(type: string, payload: unknown, backendId = "local-1") {
            for (const handler of listeners.get(type) ?? []) {
                handler(payload, backendId);
            }
        },
    };
}

async function mountSection(props: {
    settings: MobileAccessSettings;
    transport: MobileAccessTransport;
    onUpdate?: (partial: Partial<MobileAccessSettings>) => void;
    now?: () => number;
}) {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const onUpdate = props.onUpdate ?? (() => {});

    await act(async () => {
        root.render(
            <TooltipProvider>
                <MobileAccessSection
                    backendId="local-1"
                    settings={props.settings}
                    onUpdate={onUpdate}
                    transport={props.transport}
                    now={props.now}
                />
            </TooltipProvider>,
        );
        await Promise.resolve();
        await Promise.resolve();
    });

    cleanups.push(() => {
        act(() => root.unmount());
        container.remove();
    });

    return container;
}

describe("buildQrSvgData", () => {
    test("encodes a pairing URL into crisp SVG path commands with quiet zone", () => {
        const qr = buildQrSvgData(
            "taskflow://pair?host=https%3A%2F%2Fmac.tail.ts.net&code=ABCD1234",
            {
                level: "M",
                marginSize: 2,
            },
        );
        expect(qr.moduleCount).toBeGreaterThanOrEqual(21);
        expect(qr.viewBoxSize).toBe(qr.moduleCount + 4);
        expect(qr.pathData).toMatch(/^M\d+ \d+h\d+v1H\d+z/);
    });
});

describe("MobileAccessSection", () => {
    test("toggles enabled switch, updates port on blur/Enter, and reflects live status updates", async () => {
        const updates: Array<Partial<MobileAccessSettings>> = [];
        const fake = createFakeTransport({
            status: {
                enabled: false,
                state: "disabled",
                tailscalePort: 443,
                magicDnsName: null,
                authority: null,
                origin: null,
                diagnostic: null,
                message: null,
            },
            devices: [],
        });

        const container = await mountSection({
            settings: { enabled: false, tailscalePort: 443 },
            transport: fake.transport,
            onUpdate: (patch) => updates.push(patch),
        });

        expect(container.textContent).toContain("Enable Mobile Companion (Tailscale HTTPS)");
        expect(container.textContent).toContain("Mobile Companion is disabled.");
        expect(container.textContent).not.toContain("Push key");
        expect(fake.requests.some((r) => r.type === MSG.PUSH_KEY_STATUS)).toBe(false);

        // Toggle switch
        const switchBtn = container.querySelector<HTMLButtonElement>("#mobile-access-enabled");
        expect(switchBtn).not.toBeNull();
        await act(async () => {
            switchBtn?.click();
        });
        expect(updates).toContainEqual({ enabled: true });

        // Live status update -> port-conflict diagnostic
        await act(async () => {
            fake.emit(MSG.MOBILE_STATUS_CHANGED, {
                enabled: true,
                state: "error",
                tailscalePort: 443,
                magicDnsName: "mac.tail.ts.net",
                authority: null,
                origin: null,
                diagnostic: "port-conflict",
                message: "Tailscale HTTPS port 443 is already in use.",
            } satisfies MobileAccessStatus);
        });
        expect(container.textContent).toContain("Tailscale HTTPS port 443 is already in use.");
        expect(container.textContent).toContain("8443");

        // Enter port 8443 and press Enter
        const portInput = container.querySelector<HTMLInputElement>("#mobile-tailscale-port");
        expect(portInput).not.toBeNull();
        await act(async () => {
            const setter = Object.getOwnPropertyDescriptor(
                window.HTMLInputElement.prototype,
                "value",
            )?.set;
            setter?.call(portInput, "8443");
            portInput?.dispatchEvent(new Event("input", { bubbles: true }));
        });
        await act(async () => {
            portInput?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        });
        expect(updates).toContainEqual({ tailscalePort: 8443 });
    });

    test("opens QR pairing modal with inline SVG, link, and countdown, and revokes paired devices", async () => {
        const fixedNow = 1_700_000_000_000;
        const fake = createFakeTransport({
            status: {
                enabled: true,
                state: "active",
                tailscalePort: 443,
                magicDnsName: "mac.tail.ts.net",
                authority: "mac.tail.ts.net",
                origin: "https://mac.tail.ts.net",
                diagnostic: null,
                message: null,
            },
            devices: [
                {
                    id: "dev-1",
                    deviceName: "iPhone 15 Pro",
                    createdAt: new Date(fixedNow - 60_000).toISOString(),
                    lastSeenAt: new Date(fixedNow - 10_000).toISOString(),
                    expiresAt: new Date(fixedNow + 86_400_000).toISOString(),
                    connected: true,
                },
                {
                    id: "dev-2",
                    deviceName: "iPad Pro",
                    createdAt: new Date(fixedNow - 120_000).toISOString(),
                    lastSeenAt: new Date(fixedNow - 30_000).toISOString(),
                    expiresAt: new Date(fixedNow + 86_400_000).toISOString(),
                    connected: false,
                },
            ],
        });

        const container = await mountSection({
            settings: { enabled: true, tailscalePort: 443 },
            transport: fake.transport,
            now: () => fixedNow,
        });

        expect(container.textContent).toContain("https://mac.tail.ts.net");
        expect(container.textContent).not.toContain("https://mac.tail.ts.net/mobile/");
        expect(container.textContent).toContain("iPhone 15 Pro");
        expect(container.textContent).toContain("Connected");
        expect(container.textContent).toContain("iPad Pro");
        expect(container.textContent).toContain("Offline");
        expect(container.textContent).toContain("Notifications go through Taskflow's relay");
        expect(container.textContent).toContain("Add your own key");

        // Click Pair Mobile Device
        const pairButton = [...container.querySelectorAll("button")].find((b) =>
            b.textContent?.includes("Pair Mobile Device"),
        );
        expect(pairButton).toBeDefined();
        await act(async () => {
            pairButton?.click();
            await Promise.resolve();
            await Promise.resolve();
        });

        // Dialog renders into document.body via portal
        const qrSvg = document.body.querySelector('svg[aria-label="Mobile pairing QR code"]');
        expect(qrSvg).not.toBeNull();
        const pairingUrl =
            "taskflow://pair?host=https%3A%2F%2Fstudio.tail4c21.ts.net&code=AB12CD34";
        expect(qrSvg?.querySelector("path")?.getAttribute("d")).toBe(
            buildQrSvgData(pairingUrl, { level: "M", marginSize: 2 }).pathData,
        );
        const dialogText = document.body.querySelector('[role="dialog"]')?.textContent ?? "";
        expect(dialogText).toContain(
            "taskflow://pair?host=https%3A%2F%2Fstudio.tail4c21.ts.net&code=AB12CD34",
        );
        expect(dialogText).toContain("AB12-CD34");
        expect(dialogText).toContain("studio.tail4c21.ts.net");
        expect(dialogText).toContain("Scan with the Taskflow app, or type the address and code.");
        expect(dialogText).not.toMatch(/web app|browser|\/mobile/i);
        expect(dialogText).toContain("Expires in 5:00");

        // Close modal. The code and the picture stay while it fades out.
        const restoreStyles = stubGhostAnimation();
        cleanups.push(restoreStyles);
        const doneButton = [...document.body.querySelectorAll("button")].find(
            (b) => b.textContent?.trim() === "Done",
        );
        await act(async () => {
            doneButton?.click();
            await Promise.resolve();
        });
        const fading = document.body.querySelector('[data-exit-ghost][role="dialog"]');
        expect(fading?.textContent).toBe(dialogText);
        finishGhosts();

        // Revoke single device
        const revokeButtons = [...container.querySelectorAll("button")].filter(
            (b) => b.textContent?.trim() === "Revoke",
        );
        expect(revokeButtons).toHaveLength(2);
        await act(async () => {
            revokeButtons[0].click();
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(
            fake.requests.some(
                (r) =>
                    r.type === MSG.MOBILE_DEVICE_REVOKE &&
                    (r.payload as { id: string }).id === "dev-1",
            ),
        ).toBe(true);
        expect(container.textContent).not.toContain("iPhone 15 Pro");
        expect(container.textContent).toContain("iPad Pro");

        // Revoke All
        const revokeAllBtn = [...container.querySelectorAll("button")].find(
            (b) => b.textContent?.trim() === "Revoke All",
        );
        expect(revokeAllBtn).toBeDefined();
        await act(async () => {
            revokeAllBtn?.click();
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(fake.requests.some((r) => r.type === MSG.MOBILE_DEVICES_REVOKE_ALL)).toBe(true);
        expect(container.textContent).toContain("No mobile devices paired yet.");
    });

    test("uses stable default clock without re-render thrash when QR modal opens without now prop", async () => {
        const fake = createFakeTransport({
            status: {
                enabled: true,
                state: "active",
                tailscalePort: 443,
                magicDnsName: "mac.tail.ts.net",
                authority: "mac.tail.ts.net",
                origin: "https://mac.tail.ts.net",
                diagnostic: null,
                message: null,
            },
            devices: [],
            pairResponse: {
                code: "STABLE22",
                url: "taskflow://pair?host=https%3A%2F%2Fmac.tail.ts.net&code=STABLE22",
                expiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
            },
        });

        const origSetInterval = globalThis.setInterval;
        let intervalCreations = 0;
        globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => {
            intervalCreations += 1;
            return origSetInterval(...args);
        }) as typeof setInterval;

        try {
            const container = await mountSection({
                settings: { enabled: true, tailscalePort: 443 },
                transport: fake.transport,
            });
            const pairButton = [...container.querySelectorAll("button")].find((b) =>
                b.textContent?.includes("Pair Mobile Device"),
            );
            await act(async () => {
                pairButton?.click();
                await Promise.resolve();
                await Promise.resolve();
            });
            await Bun.sleep(25);
            expect(intervalCreations).toBe(1);
            expect(
                document.body.querySelector('svg[aria-label="Mobile pairing QR code"]'),
            ).not.toBeNull();
        } finally {
            globalThis.setInterval = origSetInterval;
        }
    });
});
