import type { ApiRouter } from "../router";
import type { SettingsStore } from "../../services/settings-store";
import type { TrayStateTracker } from "../../services/tray-state-tracker";
import type { RemoteAgentService } from "../../services/remote-agent-service";
import type { RestartCoordinator } from "../../services/restart-coordinator";
import type {
    AgentAvailability,
    EditorInfo,
    RuntimeInfo,
    ShellInfo,
    SettingsUpdatePayload,
} from "@taskflow/shared";
import { jsonResponse, errorResponse } from "./response-helpers";
import { agentUsageLimits } from "../../services/usage-limits/agent-view";
import type { UsageLimitsService } from "../../services/usage-limits/service";
import { getResolvedCliHelp } from "../../services/internal-agent-skill";

interface SettingsRouteDeps {
    apiRouter: ApiRouter;
    settingsStore: SettingsStore;
    trayStateTracker: TrayStateTracker;
    remoteAgentService: RemoteAgentService;
    agents: AgentAvailability[];
    usageLimitsService?: Pick<UsageLimitsService, "get">;
    shells: ShellInfo[];
    systemShellPath: string | null;
    runtimes: RuntimeInfo[];
    editors: EditorInfo[];
    restartCoordinator?: Pick<RestartCoordinator, "onShutdownRequest">;
    requestShutdown?: () => void;
    isShutdownSignaling?: () => boolean;
}

function registerSettingsRoutes(deps: SettingsRouteDeps): void {
    const {
        apiRouter,
        settingsStore,
        trayStateTracker,
        remoteAgentService,
        agents,
        usageLimitsService,
        shells,
        systemShellPath,
        runtimes,
        editors,
        restartCoordinator,
        requestShutdown,
        isShutdownSignaling,
    } = deps;

    apiRouter.register("GET", "/api/settings", async () => {
        return jsonResponse(await settingsStore.get());
    });

    apiRouter.register("GET", "/api/app-name", async () => {
        const name = await remoteAgentService.getAppName();
        return jsonResponse({ name });
    });

    apiRouter.register("GET", "/api/cli-help", async () => {
        return new Response(getResolvedCliHelp(), {
            headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
    });

    apiRouter.register("GET", "/api/tray-state", async () => {
        return jsonResponse({ status: trayStateTracker.getAggregateState() });
    });

    apiRouter.register("PATCH", "/api/settings", async (req) => {
        let body: SettingsUpdatePayload;
        try {
            body = (await req.json()) as SettingsUpdatePayload;
        } catch {
            return errorResponse("Invalid JSON body", 400);
        }
        return jsonResponse(await settingsStore.update(body));
    });

    apiRouter.register("GET", "/api/agents", async () => {
        return jsonResponse({ agents });
    });

    if (usageLimitsService) {
        apiRouter.register("GET", "/api/usage-limits", async () =>
            jsonResponse(agentUsageLimits(await usageLimitsService.get())),
        );
    }

    // ── System info ────────────────────────────────────────────────

    apiRouter.register("GET", "/api/system/info", async () => {
        // The CLI's `--branch` needs `taskBranches`: a backend without it would ignore the branch.
        return jsonResponse({ editors, taskBranches: true });
    });

    apiRouter.register("POST", "/api/system/shutdown", async (_req, _params, ctx) => {
        if (ctx && ctx.principal !== "local" && ctx.principal !== "sdk-agent") {
            return errorResponse("Forbidden", 403);
        }
        // From here on it is an ordinary quit, unless a restart already won.
        restartCoordinator?.onShutdownRequest();
        if (requestShutdown) {
            setTimeout(() => requestShutdown(), 10);
        }
        return jsonResponse(
            { status: "shutting_down", signaling: Boolean(isShutdownSignaling?.()) },
            202,
        );
    });

    apiRouter.register("GET", "/api/shells", async () => {
        return jsonResponse({ shells, systemShellPath });
    });

    apiRouter.register("GET", "/api/runtimes", async () => {
        return jsonResponse({ runtimes });
    });
}

export { registerSettingsRoutes };
export type { SettingsRouteDeps };
