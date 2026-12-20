// Ported from t3code (MIT): apps/server/src/cli/acpMcpBridge.ts at 6e8a3394 (bridge self-invocation).
export function mcpBridgeCommand(runtime = { execPath: process.execPath, main: Bun.main }): {
    command: string;
    args: string[];
} {
    return {
        command: runtime.execPath,
        args: runtime.main.startsWith("/$bunfs/")
            ? ["mcp-stdio-bridge"]
            : [runtime.main, "mcp-stdio-bridge"],
    };
}
