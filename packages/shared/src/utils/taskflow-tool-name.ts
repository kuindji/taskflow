import { HTML_RENDER_MCP_SERVER } from "./html-render/constants";

/** Whether `toolName` is the tool `name` on Taskflow's own server, however the agent spells it. */
export function isTaskflowToolName(toolName: string, name: string): boolean {
    return [
        name,
        `mcp__${HTML_RENDER_MCP_SERVER}__${name}`,
        `${HTML_RENDER_MCP_SERVER}/${name}`,
        `${HTML_RENDER_MCP_SERVER}_${name}`,
        `${HTML_RENDER_MCP_SERVER}.${name}`,
    ].includes(toolName);
}
