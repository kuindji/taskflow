import {
    backendHttpOrigin,
    MSG,
    type MobileAccessStatus,
    type MobileDeviceRevokePayload,
    type MobileDevicesListResponse,
    type MobilePairCreateResponse,
    type MobilePushRegisterResponse,
} from "@taskflow/shared";
import type { Router } from "../ws/router";
import type { TailscaleServeService } from "../services/tailscale-serve";
import { parsePushRegister, type MobileAuthService } from "../services/mobile-auth";
import type { PushKeyStore } from "../services/push/push-key-store";

export interface MobileHandlerDeps {
    router: Router;
    tailscaleServe: TailscaleServeService;
    mobileAuth: MobileAuthService;
    connectedMobileSessionIds: () => ReadonlySet<string>;
    pushKeys: Pick<PushKeyStore, "status">;
    getLocalPort?: () => number;
    devMobileLoopbackEnabled?: boolean;
}

export function registerMobileHandlers(deps: MobileHandlerDeps): void {
    const {
        router,
        tailscaleServe,
        mobileAuth,
        connectedMobileSessionIds,
        pushKeys,
        getLocalPort,
        devMobileLoopbackEnabled,
    } = deps;

    function assertLocal(principal: string | undefined): void {
        if (principal === "mobile") {
            throw new Error("Mobile pairing administration requires a local desktop session");
        }
    }

    router.register(MSG.MOBILE_STATUS, async (_payload, ctx): Promise<MobileAccessStatus> => {
        assertLocal(ctx.principal);
        return tailscaleServe.getStatus();
    });

    router.register(
        MSG.MOBILE_PAIR_CREATE,
        async (_payload, ctx): Promise<MobilePairCreateResponse> => {
            assertLocal(ctx.principal);
            const active = tailscaleServe.getActiveAuthority();
            if (active) {
                return mobileAuth.createPairingCode(active.origin);
            }
            if (devMobileLoopbackEnabled && getLocalPort) {
                const port = getLocalPort();
                if (port > 0) {
                    return mobileAuth.createPairingCode(backendHttpOrigin(port));
                }
            }
            throw new Error("Enable Tailscale HTTPS Mobile Access before pairing a device");
        },
    );

    router.register(
        MSG.MOBILE_DEVICES_LIST,
        async (_payload, ctx): Promise<MobileDevicesListResponse> => {
            assertLocal(ctx.principal);
            return {
                devices: mobileAuth.listDevices(connectedMobileSessionIds()),
            };
        },
    );

    router.register(MSG.MOBILE_DEVICE_REVOKE, async (payload, ctx) => {
        assertLocal(ctx.principal);
        const { id } = (payload ?? {}) as Partial<MobileDeviceRevokePayload>;
        if (typeof id !== "string" || !id.trim()) {
            throw new Error('Field "id" is required');
        }
        const revoked = await mobileAuth.revokeDevice(id.trim());
        return { revoked };
    });

    router.register(MSG.MOBILE_DEVICES_REVOKE_ALL, async (_payload, ctx) => {
        assertLocal(ctx.principal);
        const revoked = await mobileAuth.revokeAll();
        return { revoked };
    });

    router.register(
        MSG.MOBILE_PUSH_REGISTER,
        async (payload, ctx): Promise<MobilePushRegisterResponse> => {
            const { principal, mobileSessionId } = ctx;
            if (principal !== "mobile" || !mobileSessionId) {
                throw new Error("Only a paired phone can register");
            }
            const push = parsePushRegister(payload);
            if (!push) throw new Error("Invalid notification settings");
            await mobileAuth.setPush(mobileSessionId, push);
            const key = await pushKeys.status();
            return {
                // A key that can't be read is there, so the phone shows the error instead.
                key: key.state === "set" || key.state === "error" ? "set" : "missing",
                lastError:
                    key.state === "error" ? key.message : mobileAuth.lastPushError(mobileSessionId),
            };
        },
    );
}
