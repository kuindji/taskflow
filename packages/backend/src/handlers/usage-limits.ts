import { MSG } from "@taskflow/shared";
import type { UsageLimitsResponse } from "@taskflow/shared";
import type { UsageLimitsService } from "../services/usage-limits/service";
import type { Router } from "../ws/router";

interface UsageLimitsHandlerDeps {
    router: Router;
    usageLimitsService: UsageLimitsService;
}

function registerUsageLimitsHandlers({ router, usageLimitsService }: UsageLimitsHandlerDeps): void {
    router.register(MSG.USAGE_LIMITS_GET, (): Promise<UsageLimitsResponse> =>
        usageLimitsService.get(),
    );
}

export { registerUsageLimitsHandlers };
