import { expect, test } from "bun:test";
import { mcpBridgeCommand } from "../self-invocation";
test("compiled and development backends invoke only the bridge subcommand", () => {
    expect(
        mcpBridgeCommand({ execPath: "/opt/tf/taskflow-backend", main: "/$bunfs/root/index.js" }),
    ).toEqual({ command: "/opt/tf/taskflow-backend", args: ["mcp-stdio-bridge"] });
    expect(
        mcpBridgeCommand({
            execPath: "/usr/local/bin/bun",
            main: "/repo/packages/backend/src/index.ts",
        }),
    ).toEqual({
        command: "/usr/local/bin/bun",
        args: ["/repo/packages/backend/src/index.ts", "mcp-stdio-bridge"],
    });
});
