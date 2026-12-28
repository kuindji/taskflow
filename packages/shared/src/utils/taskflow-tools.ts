import { HTML_PREVIEW_TOOL_NAME, HTML_RENDER_TOOL_NAME } from "./html-render/constants";
import { REQUEST_SECRET_TOOL_NAME } from "./secret-request";
import { isTaskflowToolName } from "./taskflow-tool-name";

export const CHAT_LIST_TOOL_NAME = "chat_list";
export const CHAT_READ_TOOL_NAME = "chat_read";
export const CHAT_SEND_TOOL_NAME = "chat_send";
export const USAGE_LIMITS_TOOL_NAME = "usage_limits";

/** The tools on Taskflow's own server. None of them needs the owner's approval. */
export const TASKFLOW_TOOL_NAMES = [
    HTML_RENDER_TOOL_NAME,
    HTML_PREVIEW_TOOL_NAME,
    REQUEST_SECRET_TOOL_NAME,
    CHAT_LIST_TOOL_NAME,
    CHAT_READ_TOOL_NAME,
    CHAT_SEND_TOOL_NAME,
    USAGE_LIMITS_TOOL_NAME,
] as const;

/** Whether an agent means one of Taskflow's own tools, not one of that name on another server. */
export function isOwnToolName(toolName: string): boolean {
    return TASKFLOW_TOOL_NAMES.some((name) => isTaskflowToolName(toolName, name));
}
