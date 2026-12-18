import { MSG, type SimTabClosePayload } from "@taskflow/shared";
import type { Router } from "../ws/router";
import type { SimTabService } from "../services/sim/sim-tab-service";
import { SimTabNotFoundError } from "../services/sim/types";

interface SimHandlerDeps {
    router: Router;
    simTabService: SimTabService;
}

function registerSimHandlers({ router, simTabService }: SimHandlerDeps): void {
    router.register(MSG.SIM_TABS_LIST, async () => simTabService.list());
    router.register(MSG.SIM_TAB_CLOSE, async (payload) => {
        const { id } = payload as SimTabClosePayload;
        if (!(await simTabService.close(id))) {
            throw new SimTabNotFoundError("Simulator tab not found");
        }
        return { success: true };
    });
}

export { registerSimHandlers };
