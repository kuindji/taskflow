import type { ApiRouter } from "./router";
import type { TaskStore } from "../services/task-store";
import type { PtyManager } from "../services/pty-manager";
import type { SettingsStore } from "../services/settings-store";
import type { FlowStore } from "../services/flow-store";
import type { FlowRunner } from "../services/flow-runner";
import type { GitService } from "../services/git-service";
import type { BranchService } from "../services/branch-service";
import type { ChangeTracker } from "../services/change-tracker";
import type { OwnerRemovalOptions } from "../services/session-lifecycle";
import type { TrayStateTracker } from "../services/tray-state-tracker";
import type { NotificationStore } from "../services/notification-store";
import type { BrowserTabService } from "../services/browser-tab-service";
import type { SimTabService } from "../services/sim/sim-tab-service";
import type { CdpGateway } from "../services/cdp/cdp-gateway";
import type { ScheduleStore } from "../services/schedule-store";
import type { RemoteAgentService } from "../services/remote-agent-service";
import type { SchedulerService } from "../services/scheduler-service";
import type {
    AgentAvailability,
    EditorInfo,
    RuntimeInfo,
    ShellInfo,
    WsEvent,
} from "@taskflow/shared";
import { registerTaskRoutes } from "./routes/task-routes";
import { registerSessionRoutes } from "./routes/session-routes";
import type { SessionRouteLifecycle } from "./routes/session-routes";
import { registerProjectRoutes } from "./routes/project-routes";
import { registerFlowRoutes } from "./routes/flow-routes";
import { registerScheduleRoutes } from "./routes/schedule-routes";
import { registerSettingsRoutes } from "./routes/settings-routes";
import { registerRestartRoutes } from "./routes/restart-routes";
import { registerNotificationRoutes } from "./routes/notification-routes";
import { registerBrowserRoutes } from "./routes/browser-routes";
import { registerSimRoutes } from "./routes/sim-routes";
import { registerAttributeRoutes } from "./routes/attribute-routes";
import { registerFileRoutes } from "./routes/file-routes";
import { registerMobileRoutes } from "./routes/mobile-routes";
import { registerMediaRoutes } from "./routes/media-routes";
import type { MobileAuthService } from "../services/mobile-auth";
import type { MediaAccess } from "../services/media/media-access";
import { registerAgentMessageRoutes } from "./routes/agent-message-routes";
import { registerMcpRoutes } from "./routes/mcp-routes";
import { htmlRenderTool, htmlPreviewTool } from "../services/mcp/html-tools";
import { requestSecretTool } from "../services/mcp/secret-tool";
import { usageLimitsTool } from "../services/mcp/usage-limits-tool";
import type { UsageLimitsService } from "../services/usage-limits/service";
import { chatTools } from "../services/mcp/chat-tools";
import type { AgentMessageService } from "../services/agent-message-service";
import type { SdkSessionManager } from "../services/sdk/sdk-session-manager";
import type { SecretRequestService } from "../services/secrets/secret-request-service";
import type { HtmlRenderService } from "../services/html-render/html-render-service";
import type { AttachmentStore } from "../services/media/attachments";
import type { RestartCoordinator } from "../services/restart-coordinator";
import type { RestartResumer } from "../services/restart-resumer";
import type { WikiIndexService } from "../services/wiki-index";

interface ApiRouteDeps {
    apiRouter: ApiRouter;
    taskStore: TaskStore;
    ptyManager: PtyManager;
    broadcast: (event: WsEvent) => void;
    settingsStore: SettingsStore;
    flowStore: FlowStore;
    flowRunner: FlowRunner;
    gitService: GitService;
    branches: BranchService;
    generateTitle?: (taskId: string, description: string, initCommand?: string) => void;
    createWorktree?: (taskId: string, nameSource: string, initCommand?: string) => Promise<void>;
    changeTracker?: ChangeTracker;
    wikiIndex?: Pick<WikiIndexService, "evict">;
    agents: AgentAvailability[];
    sessionLifecycle: SessionRouteLifecycle;
    schedulerService: SchedulerService;
    trayStateTracker: TrayStateTracker;
    notificationStore: NotificationStore;
    browserTabService: BrowserTabService;
    simTabService?: SimTabService;
    cdpGateway: CdpGateway;
    cdpKeyFor: (tabId: string) => string;
    scheduleStore: ScheduleStore;
    shells: ShellInfo[];
    systemShellPath: string | null;
    runtimes: RuntimeInfo[];
    editors: EditorInfo[];
    generateScheduleName: (prompt: string) => Promise<string>;
    remoteAgentService: RemoteAgentService;
    withTaskCascadeRemoval?: <T>(
        taskId: string,
        work: () => Promise<T>,
        opts: OwnerRemovalOptions,
    ) => Promise<T>;
    withProjectRemoval?: <T>(
        projectId: string,
        work: () => Promise<T>,
        opts?: Pick<OwnerRemovalOptions, "beforeLocks">,
    ) => Promise<T>;
    /** Whether new chats and messages wait for a restart. */
    isSendingHeld?: () => boolean;
    restartResumer?: Pick<RestartResumer, "resumeNow">;
    /** Without it `/api/system/restart` answers 404. */
    restartCoordinator?: RestartCoordinator;
    requestShutdown?: () => void;
    isShutdownSignaling?: () => boolean;
    mobileAuth?: MobileAuthService;
    connectedMobileSessionIds?: () => ReadonlySet<string>;
    /** Serves `/api/media/*`; without it those routes answer 404. */
    mediaAccess?: MediaAccess;
    /** Receives `POST /api/media/upload/*`; without it uploads answer 404. */
    attachments?: AttachmentStore;
    htmlRenderService?: HtmlRenderService;
    secretRequests?: Pick<SecretRequestService, "request">;
    agentMessages?: AgentMessageService;
    usageLimitsService?: Pick<UsageLimitsService, "get">;
    chats?: Pick<SdkSessionManager, "isAnswerableByButton" | "respondRequest">;
}

function registerApiRoutes(deps: ApiRouteDeps): void {
    registerTaskRoutes(deps);
    registerAttributeRoutes(deps);
    registerSessionRoutes(deps);
    registerProjectRoutes(deps);
    registerFlowRoutes(deps);
    registerScheduleRoutes(deps);
    registerSettingsRoutes(deps);
    if (deps.restartCoordinator) {
        registerRestartRoutes({
            apiRouter: deps.apiRouter,
            restartCoordinator: deps.restartCoordinator,
        });
    }
    registerNotificationRoutes(deps);
    registerBrowserRoutes(deps);
    if (deps.simTabService) {
        registerSimRoutes({ apiRouter: deps.apiRouter, simTabService: deps.simTabService });
    }
    registerFileRoutes(deps);
    registerMobileRoutes(deps);
    registerMediaRoutes(deps);
    if (deps.agentMessages) {
        registerAgentMessageRoutes({
            apiRouter: deps.apiRouter,
            agentMessages: deps.agentMessages,
        });
    }
    const tools = [
        ...(deps.htmlRenderService
            ? [htmlRenderTool(deps.htmlRenderService), htmlPreviewTool(deps.htmlRenderService)]
            : []),
        ...(deps.secretRequests ? [requestSecretTool(deps.secretRequests)] : []),
        ...(deps.usageLimitsService ? [usageLimitsTool(deps.usageLimitsService)] : []),
        ...(deps.agentMessages ? chatTools(deps.agentMessages) : []),
    ];
    if (tools.length > 0) registerMcpRoutes(deps.apiRouter, { tools });
}

export { registerApiRoutes };
export type { ApiRouteDeps };
