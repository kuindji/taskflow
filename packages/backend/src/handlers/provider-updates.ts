import { MSG, isAgentType } from "@taskflow/shared";
import type {
    ClaudeSdkInfo,
    ProviderUpdateResult,
    ProviderUpdatesResponse,
} from "@taskflow/shared";
import type { Router } from "../ws/router";
import type { ProviderUpdateService } from "../services/provider-updates/provider-update-service";

interface ProviderUpdateHandlerDeps {
    router: Router;
    providerUpdates: Pick<ProviderUpdateService, "list" | "update">;
    claudeSdkInfo: () => ClaudeSdkInfo;
}

function fieldsOf(payload: unknown): Record<string, unknown> {
    return typeof payload === "object" && payload !== null ? { ...payload } : {};
}

function registerProviderUpdateHandlers({
    router,
    providerUpdates,
    claudeSdkInfo,
}: ProviderUpdateHandlerDeps): void {
    router.register(MSG.PROVIDER_UPDATES_LIST, (payload): Promise<ProviderUpdatesResponse> =>
        providerUpdates.list({ recheck: fieldsOf(payload).recheck === true }),
    );

    router.register(MSG.CLAUDE_SDK_INFO, () => Promise.resolve(claudeSdkInfo()));

    router.register(MSG.PROVIDER_UPDATE, async (payload): Promise<ProviderUpdateResult> => {
        const { type, confirmedSessions } = fieldsOf(payload);
        if (!isAgentType(type)) throw new Error("Field 'type' must be an agent type");
        if (
            typeof confirmedSessions !== "number" ||
            !Number.isInteger(confirmedSessions) ||
            confirmedSessions < 0
        ) {
            throw new Error("Field 'confirmedSessions' must be a whole number of at least 0");
        }
        return providerUpdates.update({ type, confirmedSessions });
    });
}

export { registerProviderUpdateHandlers };
