import { USAGE_LIMITS_TOOL_NAME } from "@taskflow/shared";
import { agentUsageLimits } from "../usage-limits/agent-view";
import type { UsageLimitsService } from "../usage-limits/service";
import { toolResult, type McpTool } from "./json-rpc";

export function usageLimitsTool(service: Pick<UsageLimitsService, "get">): McpTool {
    return {
        name: USAGE_LIMITS_TOOL_NAME,
        description:
            "Check weekly usage and remaining allowance by account for Claude, Codex and Antigravity when choosing a reviewer. pacePercent is the share of the window elapsed. Positive overPacePoints means usage is above even pace. A null pace is unknown. Check readAt and error for stale readings.",
        inputSchema: { type: "object", properties: {} },
        annotations: {
            title: "Check weekly usage limits",
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: true,
        },
        call: async () => toolResult(agentUsageLimits(await service.get())),
    };
}
